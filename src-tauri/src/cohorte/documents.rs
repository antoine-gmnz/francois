//! cohorte-native-v4 FR-3 / FR-10: the CLI's `--json` documents → contract types.
//!
//! Parsers read a `serde_json::Value` by hand rather than deriving: Cohorte's
//! documents carry dozens of fields Francois never shows, unknown fields must be
//! ignored, and only a handful are *required* (a missing one is
//! `COHORTE_OUTPUT_INVALID`). Everything else defaults, so a field Cohorte adds
//! or drops in a patch release does not take the integration down.
//!
//! Shapes were captured from `cohorte@4.2.0` (see `fixtures/v4.2.0/`).

use super::schema::{control_reply, error_message, has_controls, pending_control};
use super::{
    Checkpoint, CommandCost, ControlReply, Drive, Driver, Feature, FeatureState, Health,
    HealthCheck, HealthSummary, Metrics, Plan, PlanCriterion, PlanSurface, Ticket, Waiting,
    WaitingCode,
};
use crate::ipc::{AppError, ErrorCode};
use serde_json::Value;

const TAIL_KEEP: usize = 20;

fn invalid(what: &str) -> AppError {
    AppError::new(
        ErrorCode::CohorteOutputInvalid,
        format!("`cohorte` returned a document without {what}."),
    )
}

fn root_object(stdout: &str) -> Result<Value, AppError> {
    let v: Value = serde_json::from_str(stdout.trim()).map_err(|_| invalid("valid JSON"))?;
    if v.is_object() {
        Ok(v)
    } else {
        Err(invalid("a JSON object"))
    }
}

pub(super) fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

pub(super) fn s_or(v: &Value, key: &str, default: &str) -> String {
    s(v, key).unwrap_or_else(|| default.to_string())
}

fn required(v: &Value, key: &str, what: &str) -> Result<String, AppError> {
    s(v, key)
        .filter(|x| !x.is_empty())
        .ok_or_else(|| invalid(what))
}

pub fn parse_ticket(v: &Value) -> Result<Ticket, AppError> {
    Ok(Ticket {
        id: required(v, "id", "a ticket id")?,
        title: required(v, "title", "a ticket title")?,
        status: required(v, "status", "a ticket status")?,
        kind: s_or(v, "type", "feature"),
        priority: s_or(v, "priority", "medium"),
        size: s_or(v, "size", "?"),
        requester: s_or(v, "requester", ""),
        need: s_or(v, "need", ""),
        criteria: v
            .get("criteria")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|c| c.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
        parent: s(v, "parent"),
        pr: s(v, "pr"),
        updated: s_or(v, "updated", ""),
        acceptance: v
            .get("acceptance")
            .and_then(|a| a.get("summary"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned),
        acceptance_at: v
            .get("acceptance")
            .and_then(|a| a.get("at"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned),
    })
}

/// `feature.pr` is an object `{number, url, state, checks}` on the real 4.2.0 and 4.3.0
/// (cohorte-native-v4 §5, amended by FRAN-104). A bare string is still read as the url.
fn pr_url(feature: &Value) -> Option<String> {
    s(feature, "pr").or_else(|| feature.get("pr").and_then(|p| s(p, "url")))
}

pub fn parse_feature(v: &Value) -> Result<Feature, AppError> {
    let id = required(v, "id", "a feature id")?;
    let checkpoint = v
        .get("checkpoint")
        .filter(|c| c.is_object())
        .map(|c| Checkpoint {
            kind: s_or(c, "kind", ""),
            reason: s(c, "reason"),
            opened_at: s_or(c, "openedAt", ""),
        });
    Ok(Feature {
        ticket_id: s(v, "ticketId").unwrap_or_else(|| id.clone()),
        title: s_or(v, "title", ""),
        phase: required(v, "phase", "a feature phase")?,
        checkpoint,
        worktree: s(v, "worktree"),
        branch: s(v, "branch"),
        pr: pr_url(v),
        pull_request: v
            .get("pr")
            .and_then(|p| serde_json::from_value(p.clone()).ok()),
        rounds: v.get("rounds").and_then(Value::as_u64).unwrap_or(0),
        cost_usd: v.get("costUsd").and_then(Value::as_f64).unwrap_or(0.0),
        error: s(v, "error"),
        warning: s(v, "warning"),
        updated_at: s_or(v, "updatedAt", ""),
        created_at: s(v, "createdAt"),
        project_id: s(v, "projectId"),
        lead_run_id: s(v, "leadRunId"),
        current_run_id: s(v, "currentRunId"),
        plan: v.get("plan").filter(|p| p.is_object()).map(parse_plan),
        stages: super::history::parse_stages(v),
        decisions: super::history::parse_decisions(v),
        spec: None,
        spec_declared: s(v, "spec").or_else(|| s(v, "specPath")),
        id,
    })
}

pub(super) fn objects<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|x| x.is_object())
}

/// An array of strings; non-string entries are dropped, or read through their
/// `text`/`question` field when they are objects (Cohorte's shapes are not pinned).
fn strings(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|x| {
            x.as_str()
                .map(str::to_owned)
                .or_else(|| s(x, "text"))
                .or_else(|| s(x, "question"))
        })
        .collect()
}

fn parse_plan(p: &Value) -> Plan {
    Plan {
        summary: s_or(p, "summary", ""),
        criteria: p
            .get("criteria")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
            .filter_map(|(i, c)| {
                let text = c.as_str().map(str::to_owned).or_else(|| s(c, "text"))?;
                Some(PlanCriterion {
                    id: s(c, "id").unwrap_or_else(|| format!("C{}", i + 1)),
                    text,
                })
            })
            .collect(),
        surfaces: objects(p, "surfaces")
            .map(|x| PlanSurface {
                key: s_or(x, "key", ""),
                tasks: strings(x, "tasks"),
            })
            .collect(),
        risks: strings(p, "risks"),
        assumptions: strings(p, "assumptions"),
        questions: strings(p, "questions"),
        size: s(p, "size"),
    }
}

/// Cohorte's `driver` → the contract's `{by, pid}` (`cli` = another terminal).
fn driver_of(feature: &Value) -> Option<Driver> {
    let d = feature.get("driver").filter(|d| d.is_object())?;
    Some(Driver {
        by: if d.get("by").and_then(Value::as_str) == Some("ui") {
            "ui"
        } else {
            "terminal"
        },
        pid: d.get("pid").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// `phase` values after which nothing more will happen on its own.
pub fn is_terminal_phase(phase: &str) -> bool {
    matches!(phase, "done" | "abandoned" | "failed")
}

fn question_texts(entries: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for e in entries {
        match e.get("questions").and_then(Value::as_array) {
            Some(qs) if !qs.is_empty() => out.extend(qs.iter().cloned()),
            _ => {
                if let Some(w) = e.get("what").and_then(Value::as_str) {
                    out.push(Value::String(w.to_string()));
                }
            }
        }
    }
    out
}

/// cohorte 4.3.0's structured marker for a checkpoint only a terminal can
/// answer: `rest.answerAt`, else `feature.checkpoint.answerAt`. Only the value
/// `"terminal"` is known; anything else is dropped rather than guessed at.
fn answer_at(rest: Option<&Value>, checkpoint: Option<&Value>) -> Option<String> {
    [rest, checkpoint]
        .into_iter()
        .flatten()
        .filter_map(|v| v.get("answerAt").and_then(Value::as_str))
        .find(|a| *a == "terminal")
        .map(str::to_owned)
}

/// FR-10, with the precedence this integration settled on. `autopilot --status`
/// always exits 0 and its `rest` never says `question`/`elsewhere`, so for a
/// polled document the code is derived from the document itself:
///
///  1. `rest.code` 4 / 5 (action documents) → `elsewhere` / `person`;
///  2. a parked question (`waiting[]` non-empty, or `rest.code` 3) → `question`;
///  3. an open checkpoint, or the lead waiting → `checkpoint` / `lead` — except a
///     lead wait while our own drive still runs (a reply is being worked on) → `none`;
///  4. phase `failed` (or `rest.code` 1) → `error`;
///  5. a foreign `driver` that no detached drive of ours explains → `elsewhere`;
///  6. otherwise `none`.
pub fn derive_waiting(
    rest: Option<&Value>,
    parked: &[Value],
    feature: &Value,
    drive: Option<&Drive>,
) -> Waiting {
    let rest_code = rest.and_then(|r| r.get("code")).and_then(Value::as_i64);
    let rest_word = rest.and_then(|r| s(r, "waiting"));
    let rest_reason = rest.and_then(|r| s(r, "reason"));
    let phase = s_or(feature, "phase", "");
    let checkpoint = feature.get("checkpoint").filter(|c| c.is_object());
    let driver = driver_of(feature);
    let answer_at = answer_at(rest, checkpoint);

    let mk = |code: WaitingCode, word: String, reason: Option<String>| Waiting {
        code,
        word,
        reason,
        questions: None,
        driver: None,
        answer_at: answer_at.clone(),
    };

    if rest_code == Some(4) {
        let mut w = mk(WaitingCode::Elsewhere, "elsewhere".into(), rest_reason);
        w.driver = driver;
        return w;
    }
    if rest_code == Some(5) {
        return mk(
            WaitingCode::Person,
            rest_word.unwrap_or_else(|| "person".into()),
            rest_reason,
        );
    }
    if !parked.is_empty() || rest_code == Some(3) {
        let mut w = mk(
            WaitingCode::Question,
            "question".into(),
            rest_reason.or_else(|| checkpoint.and_then(|c| s(c, "reason"))),
        );
        let qs = question_texts(parked);
        if !qs.is_empty() {
            w.questions = Some(qs);
        }
        return w;
    }
    let lead_word = rest_word.as_deref() == Some("lead");
    let lead_by_phase = rest.is_none()
        && phase == "framing"
        && !feature
            .get("sessionLead")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        && feature.get("currentRunId").is_none_or(Value::is_null);
    if checkpoint.is_some() || rest_code == Some(2) || lead_word || lead_by_phase {
        if lead_word || (checkpoint.is_none() && (lead_by_phase || phase == "framing")) {
            // Our own drive is still running the lead's turn (a reply was just
            // sent): the lead is working, not waiting — no reply box yet.
            if checkpoint.is_none() && drive.is_some_and(|d| d.running) {
                return mk(WaitingCode::None, phase, None);
            }
            return mk(
                WaitingCode::Lead,
                "lead".into(),
                rest_reason.or_else(|| s(feature, "error")),
            );
        }
        let word = rest_word
            .or_else(|| checkpoint.and_then(|c| s(c, "kind")))
            .unwrap_or_else(|| "checkpoint".into());
        let reason = rest_reason.or_else(|| checkpoint.and_then(|c| s(c, "reason")));
        return mk(WaitingCode::Checkpoint, word, reason);
    }
    if phase == "failed" || rest_code == Some(1) {
        return mk(
            WaitingCode::Error,
            "failed".into(),
            rest_reason.or_else(|| s(feature, "error")),
        );
    }
    if driver.is_some() && !is_terminal_phase(&phase) && !drive.is_some_and(|d| d.running) {
        let mut w = mk(WaitingCode::Elsewhere, "elsewhere".into(), None);
        w.driver = driver;
        return w;
    }
    mk(WaitingCode::None, rest_word.unwrap_or(phase), None)
}

fn parse_drive(v: &Value) -> Option<Drive> {
    let d = v.get("drive").filter(|d| d.is_object())?;
    let tail: Vec<String> = d
        .get("tail")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|l| l.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let skip = tail.len().saturating_sub(TAIL_KEEP);
    Some(Drive {
        pid: d.get("pid").and_then(Value::as_u64).unwrap_or(0),
        log: s_or(d, "log", ""),
        running: d.get("running").and_then(Value::as_bool).unwrap_or(false),
        tail: tail.into_iter().skip(skip).collect(),
        started_at: s(d, "startedAt"),
    })
}

/// A feature object (from a list or a detach document) with no status detail.
/// `controls` is the list document's (`TicketList::controls`): a nested
/// feature object carries no `schema` of its own.
pub fn feature_state_from_feature(
    raw: &Value,
    account_id: Option<String>,
    now: u64,
    controls: bool,
) -> Result<FeatureState, AppError> {
    let feature = parse_feature(raw)?;
    Ok(FeatureState {
        waiting: derive_waiting(None, &[], raw, None),
        feature,
        drive: None,
        account_id,
        polled_at: now,
        controls,
        control: None,
    })
}

pub struct TicketList {
    pub tickets: Vec<Ticket>,
    /// `(ticketId, feature object)` for every ticket that has one.
    pub features: Vec<(String, Value)>,
    /// `has_controls` of the list document.
    pub controls: bool,
    /// cohorte-lisible CL-8: `feature.spec` per ticket, resolved by `poller::fetch_list`
    /// before the state lock is taken (it stats the disk). Empty = none known.
    pub specs: std::collections::HashMap<String, String>,
}

pub fn parse_ticket_list(stdout: &str) -> Result<TicketList, AppError> {
    let doc = root_object(stdout)?;
    let arr = doc
        .get("tickets")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("a `tickets` array"))?;
    let mut tickets = Vec::with_capacity(arr.len());
    let mut features = Vec::new();
    for t in arr {
        let ticket = parse_ticket(t)?;
        if let Some(f) = t.get("feature").filter(|f| f.is_object()) {
            features.push((ticket.id.clone(), f.clone()));
        }
        tickets.push(ticket);
    }
    Ok(TicketList {
        tickets,
        features,
        controls: has_controls(&doc),
        specs: Default::default(),
    })
}

pub struct StatusDoc {
    pub ticket: Option<Ticket>,
    pub state: FeatureState,
}

/// `autopilot <id> --status --json`.
pub fn parse_status(
    stdout: &str,
    account_id: Option<String>,
    now: u64,
) -> Result<StatusDoc, AppError> {
    let doc = root_object(stdout)?;
    let raw = doc
        .get("feature")
        .filter(|f| f.is_object())
        .ok_or_else(|| invalid("a `feature`"))?;
    let feature = parse_feature(raw)?;
    let parked: Vec<Value> = doc
        .get("waiting")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let drive = parse_drive(&doc);
    let waiting = derive_waiting(doc.get("rest"), &parked, raw, drive.as_ref());
    Ok(StatusDoc {
        ticket: doc.get("ticket").and_then(|t| parse_ticket(t).ok()),
        state: FeatureState {
            feature,
            waiting,
            drive,
            account_id,
            polled_at: now,
            controls: has_controls(&doc),
            control: pending_control(&doc),
        },
    })
}

pub struct ActDoc {
    pub ticket: Option<Ticket>,
    pub feature: Option<FeatureState>,
    /// cohorte-drive-control: the reply of `autopilot --pause|--cancel|--resume`.
    pub control: Option<ControlReply>,
    /// `error.message` of a `cohorte.error/1` document (4.3 prints one on
    /// stdout when a verb fails, e.g. exit 1 "not running the autopilot").
    pub error: Option<String>,
}

/// The document an action verb prints. Two shapes exist: the settled one
/// (`{rest, next, ticket, feature}`) and the detach one (`{detached, feature,
/// next}`, or `{detached: null, exitCode, log, feature}`), plus `ticket create`
/// (`{ticket}`). All fields optional — an action's success is its exit code.
pub fn parse_action(
    stdout: &str,
    account_id: Option<String>,
    now: u64,
) -> Result<ActDoc, AppError> {
    let doc = root_object(stdout)?;
    let ticket = doc.get("ticket").and_then(|t| parse_ticket(t).ok());
    let feature = match doc.get("feature").filter(|f| f.is_object()) {
        Some(raw) => {
            let f = parse_feature(raw)?;
            let drive = doc
                .get("detached")
                .filter(|d| d.is_object())
                .map(|d| Drive {
                    pid: d.get("pid").and_then(Value::as_u64).unwrap_or(0),
                    log: s_or(d, "log", ""),
                    running: true,
                    tail: Vec::new(),
                    started_at: s(d, "startedAt"),
                });
            Some(FeatureState {
                waiting: derive_waiting(doc.get("rest"), &[], raw, drive.as_ref()),
                feature: f,
                drive,
                account_id,
                polled_at: now,
                controls: has_controls(&doc),
                control: None,
            })
        }
        None => None,
    };
    Ok(ActDoc {
        ticket,
        feature,
        control: control_reply(&doc),
        error: error_message(&doc),
    })
}

/// `doctor --json` (exit 1 with a document still wins, FR-10).
pub fn parse_health(stdout: &str, now: u64) -> Result<Health, AppError> {
    let doc = root_object(stdout)?;
    let checks_raw = doc
        .get("checks")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("a `checks` array"))?;
    let mut checks = Vec::with_capacity(checks_raw.len());
    for c in checks_raw {
        checks.push(HealthCheck {
            id: required(c, "id", "a check id")?,
            label: s_or(c, "label", ""),
            status: required(c, "status", "a check status")?,
            detail: s_or(c, "detail", ""),
            fix: s(c, "fix").filter(|f| !f.trim().is_empty()),
        });
    }
    let summary = doc.get("summary").ok_or_else(|| invalid("a `summary`"))?;
    let n = |k: &str| summary.get(k).and_then(Value::as_u64).unwrap_or(0);
    Ok(Health {
        checks,
        summary: HealthSummary {
            ok: n("ok"),
            warn: n("warn"),
            bad: n("bad"),
            skip: n("skip"),
        },
        polled_at: now,
    })
}

/// `metrics <root> --days=N --json` → the contract's `CohorteMetrics`.
/// Cohorte reports `{totals: {cost}, commands: [{command, runs, cost: {total},
/// wallS: {total}}]}`; the contract flattens that (`wallS.total` seconds → minutes).
pub fn parse_metrics(stdout: &str, days: u64) -> Result<Metrics, AppError> {
    let doc = root_object(stdout)?;
    let cost_usd = doc
        .get("totals")
        .and_then(|t| t.get("cost"))
        .and_then(Value::as_f64)
        .ok_or_else(|| invalid("`totals.cost`"))?;
    let rows = doc
        .get("commands")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("a `commands` array"))?;
    let by_command = rows
        .iter()
        .map(|r| {
            Ok(CommandCost {
                command: required(r, "command", "a command name")?,
                runs: r.get("runs").and_then(Value::as_u64).unwrap_or(0),
                cost_usd: r
                    .get("cost")
                    .and_then(|c| c.get("total"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                minutes: r
                    .get("wallS")
                    .and_then(|w| w.get("total"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    / 60.0,
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(Metrics {
        days,
        cost_usd,
        by_command,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = include_str!("fixtures/v4.2.0/ticket-list.json");
    const STATUS_FRAMING: &str = include_str!("fixtures/v4.2.0/status-framing.json");
    const STATUS_CP2: &str = include_str!("fixtures/v4.2.0/status-cp2.json");
    const STATUS_ELSEWHERE: &str = include_str!("fixtures/v4.2.0/status-elsewhere.json");
    // Captured live: the detached autopilot met a security question, which
    // 4.2.0 answers only at an interactive `cohorte autopilot <id>`.
    const STATUS_CP2_TERMINAL_Q: &str =
        include_str!("fixtures/v4.2.0/status-cp2-terminal-question.json");
    // Captured from cohorte 4.3.0: the same terminal-only question, now with
    // the structured `answerAt: "terminal"` on `rest` and on the checkpoint.
    const STATUS_CP2_ANSWER_AT: &str =
        include_str!("fixtures/v4.3.0/status-cp2-answer-at-terminal.json");
    const ACT_CP2: &str = include_str!("fixtures/v4.2.0/autopilot-cp2.json");
    const ACT_ELSEWHERE: &str = include_str!("fixtures/v4.2.0/autopilot-elsewhere.json");
    const TAKE: &str = include_str!("fixtures/v4.2.0/take.json");
    const CREATE: &str = include_str!("fixtures/v4.2.0/ticket-create.json");
    const DOCTOR: &str = include_str!("fixtures/v4.2.0/doctor.json");
    const METRICS: &str = include_str!("fixtures/v4.2.0/metrics.json");
    // Hand-built from `status()` in bin/flow.js — a parked question cannot be
    // produced without running `claude`, so no capture pins it.
    const STATUS_QUESTION: &str = include_str!("fixtures/v4.2.0/status-question.synthetic.json");
    // Hand-built from `rollup()` in scripts/metrics/collect.mjs — the throwaway
    // project has no transcripts, so the captured `commands` array is empty.
    const METRICS_ROWS: &str = include_str!("fixtures/v4.2.0/metrics-rows.synthetic.json");

    #[test]
    fn the_ticket_list_fixture_parses_with_and_without_a_feature() {
        let l = parse_ticket_list(LIST).unwrap();
        assert_eq!(l.tickets.len(), 2);
        let t = l
            .tickets
            .iter()
            .find(|t| t.id == "add-login")
            .expect("add-login");
        assert_eq!(t.kind, "feature");
        assert_eq!(t.criteria, ["can sign in"]);
        assert_eq!(l.features.len(), 1, "only the taken ticket has a feature");
        assert_eq!(l.features[0].0, "add-login");
    }

    #[test]
    fn a_list_derived_feature_keeps_its_lead_session_as_none() {
        let l = parse_ticket_list(LIST).unwrap();
        let st = feature_state_from_feature(&l.features[0].1, None, 1, l.controls).unwrap();
        // framed in the user's own Claude Code session: nothing waits in Francois
        assert_eq!(st.waiting.code, WaitingCode::None);
        assert_eq!(st.feature.phase, "framing");
        assert_eq!(st.feature.branch.as_deref(), Some("feature/add-login"));
    }

    #[test]
    fn status_framing_parses_the_drive_and_ignores_unknown_fields() {
        let d = parse_status(STATUS_FRAMING, Some("acct".into()), 7).unwrap();
        assert_eq!(d.state.feature.id, "add-login");
        assert_eq!(d.state.account_id.as_deref(), Some("acct"));
        let drive = d.state.drive.expect("the fixture has a (finished) drive");
        assert!(!drive.running);
        assert!(drive.tail.len() <= TAIL_KEEP);
        assert_eq!(d.ticket.unwrap().status, "framing");
    }

    #[test]
    fn an_added_unknown_field_is_ignored() {
        let mut v: Value = serde_json::from_str(STATUS_FRAMING).unwrap();
        v["brandNewField"] = serde_json::json!({"x": 1});
        v["feature"]["alsoNew"] = serde_json::json!(true);
        v["ticket"]["andThis"] = serde_json::json!([1]);
        assert!(parse_status(&v.to_string(), None, 0).is_ok());
    }

    #[test]
    fn an_open_checkpoint_is_a_checkpoint_wait() {
        let d = parse_status(STATUS_CP2, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::Checkpoint);
        assert_eq!(d.state.waiting.word, "cp2");
        assert_eq!(
            d.state.waiting.reason.as_deref(),
            Some("Which auth provider?")
        );
        let cp = d.state.feature.checkpoint.unwrap();
        assert_eq!(cp.kind, "cp2");
    }

    #[test]
    fn a_terminal_only_question_parks_as_a_plain_cp2_checkpoint() {
        let d = parse_status(STATUS_CP2_TERMINAL_Q, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::Checkpoint);
        assert_eq!(d.state.waiting.word, "cp2");
        // no structured question: only the prose reason says where to answer
        assert!(d.state.waiting.questions.is_none_or(|q| q.is_empty()));
        let reason = d.state.waiting.reason.as_deref().expect("a reason");
        assert!(reason.contains("answered only at the terminal"), "{reason}");
        assert!(
            reason.contains("`cohorte autopilot export-csv`"),
            "{reason}"
        );
        let cp = d.state.feature.checkpoint.expect("the open checkpoint");
        assert_eq!(cp.kind, "cp2");
        assert_eq!(cp.reason.as_deref(), Some(reason));
    }

    #[test]
    fn a_4_2_terminal_only_question_has_no_answer_at_marker() {
        // 4.2.0 says it only in prose: the field stays absent (and off the wire).
        let d = parse_status(STATUS_CP2_TERMINAL_Q, None, 0).unwrap();
        assert_eq!(d.state.waiting.answer_at, None);
        let v = serde_json::to_value(&d.state.waiting).unwrap();
        assert!(v.get("answerAt").is_none(), "{v}");
    }

    #[test]
    fn a_4_3_terminal_only_question_carries_answer_at_terminal() {
        let d = parse_status(STATUS_CP2_ANSWER_AT, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::Checkpoint);
        assert_eq!(d.state.waiting.word, "cp2");
        assert_eq!(d.state.waiting.answer_at.as_deref(), Some("terminal"));
        let v = serde_json::to_value(&d.state.waiting).unwrap();
        assert_eq!(v["answerAt"], "terminal");
    }

    #[test]
    fn answer_at_is_read_from_the_checkpoint_when_rest_is_absent() {
        // list-derived states have no `rest`: the checkpoint's marker is enough
        let f = serde_json::json!({"id":"a","phase":"cp2",
            "checkpoint":{"kind":"cp2","reason":"r","openedAt":"x","answerAt":"terminal"}});
        let w = derive_waiting(None, &[], &f, None);
        assert_eq!(w.answer_at.as_deref(), Some("terminal"));
    }

    #[test]
    fn an_unknown_answer_at_value_is_ignored() {
        let f = serde_json::json!({"id":"a","phase":"cp2",
            "checkpoint":{"kind":"cp2","reason":"r","openedAt":"x","answerAt":"phone"}});
        let rest = serde_json::json!({"code":2,"waiting":"cp2","answerAt":"anywhere"});
        assert_eq!(derive_waiting(Some(&rest), &[], &f, None).answer_at, None);
        assert_eq!(derive_waiting(None, &[], &f, None).answer_at, None);
    }

    #[test]
    fn a_parked_question_outranks_the_checkpoint_and_carries_its_text() {
        let d = parse_status(STATUS_QUESTION, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::Question);
        let qs = d.state.waiting.questions.expect("questions");
        assert!(!qs.is_empty());
    }

    #[test]
    fn the_status_document_never_says_elsewhere_so_a_checkpoint_still_wins() {
        // status-elsewhere is `--status` on a feature whose lease is foreign AND
        // whose checkpoint is open: the person's action is the checkpoint.
        let d = parse_status(STATUS_ELSEWHERE, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::Checkpoint);
    }

    #[test]
    fn an_action_document_with_exit_4_is_elsewhere_with_its_driver() {
        let d = parse_action(ACT_ELSEWHERE, None, 0).unwrap();
        let w = d.feature.unwrap().waiting;
        assert_eq!(w.code, WaitingCode::Elsewhere);
        assert_eq!(
            w.driver,
            Some(Driver {
                by: "ui",
                pid: 65712
            })
        );
    }

    #[test]
    fn an_action_document_with_exit_2_is_a_checkpoint() {
        let d = parse_action(ACT_CP2, None, 0).unwrap();
        assert_eq!(d.feature.unwrap().waiting.code, WaitingCode::Checkpoint);
    }

    #[test]
    fn the_take_and_create_documents_parse() {
        assert!(parse_action(TAKE, None, 0).unwrap().feature.is_some());
        let c = parse_action(CREATE, None, 0).unwrap();
        assert!(c.feature.is_none());
        assert_eq!(c.ticket.unwrap().status, "validate");
    }

    /// jira-cohorte-bridge FR-3 / FR-8, pinned against the real cohorte 4.2.0 (FRAN-36): a
    /// ticket filed as `"<KEY> <name>"` gets an id that starts with the lowercased key, keeps its
    /// title verbatim (the link's title check reads it), echoes `--requester` / `--priority`, and
    /// a second filing of the same title takes cohorte's `-2` suffix.
    #[test]
    fn a_ticket_filed_from_jira_carries_the_key_prefix_in_its_id() {
        let t = parse_action(
            include_str!("fixtures/v4.2.0/ticket-create-jira.json"),
            None,
            0,
        )
        .unwrap()
        .ticket
        .unwrap();
        assert_eq!(t.id, "orb-412-oauth-state-retry");
        assert_eq!(t.title, "ORB-412 OAuth state retry");
        assert_eq!(
            (t.requester.as_str(), t.priority.as_str()),
            ("Léa M.", "high")
        );
        assert_eq!((t.kind.as_str(), t.status.as_str()), ("bug", "validate"));
        let again = parse_action(
            include_str!("fixtures/v4.2.0/ticket-create-jira-collision.json"),
            None,
            0,
        )
        .unwrap()
        .ticket
        .unwrap();
        assert_eq!(again.id, "orb-412-oauth-state-retry-2");
        assert_eq!(again.title, "ORB-412 OAuth state retry");
    }

    #[test]
    fn a_detach_document_has_a_feature_and_no_ticket() {
        let doc = serde_json::json!({
            "detached": {"pid": 9, "log": "/l"},
            "feature": serde_json::from_str::<Value>(STATUS_CP2).unwrap()["feature"],
            "next": "cohorte autopilot x --follow"
        });
        let d = parse_action(&doc.to_string(), None, 0).unwrap();
        assert!(d.ticket.is_none());
        assert!(d.feature.unwrap().drive.unwrap().running);
    }

    #[test]
    fn a_failed_phase_is_an_error_wait_and_a_lead_wait_is_a_lead() {
        let failed =
            serde_json::json!({"id":"a","phase":"failed","error":"boom","checkpoint":null});
        let w = derive_waiting(None, &[], &failed, None);
        assert_eq!(
            (w.code, w.reason.as_deref()),
            (WaitingCode::Error, Some("boom"))
        );
        let lead =
            serde_json::json!({"id":"a","phase":"framing","sessionLead":false,"currentRunId":null});
        assert_eq!(
            derive_waiting(None, &[], &lead, None).code,
            WaitingCode::Lead
        );
        let rest = serde_json::json!({"code":2,"waiting":"lead","reason":"reply"});
        assert_eq!(
            derive_waiting(Some(&rest), &[], &lead, None).code,
            WaitingCode::Lead
        );
    }

    #[test]
    fn a_foreign_driver_on_an_active_feature_is_elsewhere_but_ours_is_not() {
        let f = serde_json::json!({"id":"a","phase":"autopilot","driver":{"pid":3,"by":"cli"}});
        let w = derive_waiting(None, &[], &f, None);
        assert_eq!(w.code, WaitingCode::Elsewhere);
        assert_eq!(
            w.driver,
            Some(Driver {
                by: "terminal",
                pid: 3
            })
        );
        let running = Drive {
            pid: 3,
            log: String::new(),
            running: true,
            tail: vec![],
            started_at: None,
        };
        assert_eq!(
            derive_waiting(None, &[], &f, Some(&running)).code,
            WaitingCode::None
        );
    }

    #[test]
    fn a_lead_wait_while_our_drive_runs_is_the_lead_working() {
        let f = serde_json::json!({"id":"a","phase":"framing","currentRunId":null});
        let rest = serde_json::json!({"code":2,"waiting":"lead","reason":"reply"});
        let running = Drive {
            pid: 9,
            log: String::new(),
            running: true,
            tail: vec![],
            started_at: None,
        };
        assert_eq!(
            derive_waiting(Some(&rest), &[], &f, Some(&running)).code,
            WaitingCode::None
        );
        let stopped = Drive {
            running: false,
            ..running
        };
        assert_eq!(
            derive_waiting(Some(&rest), &[], &f, Some(&stopped)).code,
            WaitingCode::Lead
        );
    }

    #[test]
    fn missing_required_fields_are_output_invalid() {
        for bad in [
            "not json",
            "[]",
            r#"{"tickets":[{"title":"x","status":"backlog"}]}"#,
            r#"{"nope":1}"#,
        ] {
            let e = parse_ticket_list(bad).err().expect(bad);
            assert_eq!(e.code, ErrorCode::CohorteOutputInvalid, "{bad}");
        }
        let e = parse_status(r#"{"feature":{"id":"a"}}"#, None, 0)
            .err()
            .unwrap();
        assert_eq!(e.code, ErrorCode::CohorteOutputInvalid);
    }

    #[test]
    fn doctor_parses_with_its_summary_and_fixes() {
        let h = parse_health(DOCTOR, 5).unwrap();
        assert_eq!(h.summary.bad, 4);
        assert_eq!(h.polled_at, 5);
        assert!(h.checks.iter().any(|c| c.id == "core" && c.fix.is_some()));
        assert!(h
            .checks
            .iter()
            .any(|c| c.status == "skip" && c.fix.is_none()));
    }

    #[test]
    fn metrics_flatten_totals_and_command_rows() {
        let empty = parse_metrics(METRICS, 30).unwrap();
        assert_eq!(
            (empty.days, empty.cost_usd, empty.by_command.len()),
            (30, 0.0, 0)
        );
        let m = parse_metrics(METRICS_ROWS, 30).unwrap();
        assert!((m.cost_usd - 3.5).abs() < 1e-9);
        assert_eq!(m.by_command[0].command, "/cohorte-lead");
        assert_eq!(m.by_command[0].runs, 2);
        assert!((m.by_command[0].minutes - 2.0).abs() < 1e-9);
    }

    #[test]
    fn contract_shapes_serialize_camel_case() {
        let d = parse_status(STATUS_CP2, None, 3).unwrap();
        let v = serde_json::to_value(&d.state).unwrap();
        assert_eq!(v["feature"]["ticketId"], "add-login");
        assert!(v["feature"]["checkpoint"]["openedAt"].is_string());
        assert_eq!(v["waiting"]["code"], "checkpoint");
        assert_eq!(v["polledAt"], 3);
        assert!(v["accountId"].is_null());
    }

    /// cohorte-native-v4 §5, amended by FRAN-104: `feature.pr` is an object on the real CLIs.
    #[test]
    fn a_features_pull_request_is_read_whole_and_pr_is_its_url() {
        use super::super::PullRequestState;
        let url = "https://github.com/acme/cohorte-probe/pull/1";
        let doc = include_str!("fixtures/v4.2.0/status-pr-open.json");
        let f = parse_status(doc, None, 1).unwrap().state.feature;
        assert_eq!(f.pr.as_deref(), Some(url));
        assert_eq!(
            serde_json::to_value(&f).unwrap()["pullRequest"],
            serde_json::json!({"number": 1, "url": url, "state": "OPEN", "checks": null})
        );
        let of = |pr: Value| {
            parse_feature(&serde_json::json!({"id": "a", "phase": "pr", "pr": pr})).unwrap()
        };
        // Without `checks`, as `cohorte watch` writes it.
        let f = of(serde_json::json!({"number": 1, "url": url, "state": "MERGED"}));
        assert_eq!(f.pull_request.unwrap().state, PullRequestState::Merged);
        // A state nobody has seen, or a bare link: the url stays, no state is made up.
        for pr in [
            serde_json::json!({"number": 1, "url": url, "state": "QUEUED"}),
            Value::String(url.into()),
        ] {
            let f = of(pr);
            assert_eq!((f.pr.as_deref(), &f.pull_request), (Some(url), &None));
        }
        let none = serde_json::to_value(of(Value::Null)).unwrap();
        assert!(none["pr"].is_null() && none.get("pullRequest").is_none());
    }

    /// jira-epic-cohorte §4.3 row 2 rests on this: the real merged documents give a MERGED state.
    #[test]
    fn the_probes_merged_documents_read_as_merged() {
        use super::super::PullRequestState;
        for doc in [
            include_str!("fixtures/v4.2.0/autopilot-pr-merged.json"),
            include_str!("fixtures/v4.3.0/autopilot-pr-merged.json"),
        ] {
            let v: Value = serde_json::from_str(doc).unwrap();
            let f = parse_feature(&v["feature"]).unwrap();
            assert_eq!(f.pull_request.unwrap().state, PullRequestState::Merged);
        }
        // `cohorte watch` writes the object without `checks`: every pr it sent is read whole.
        let mut states = Vec::new();
        for line in include_str!("fixtures/v4.3.0/watch-pr-merged.ndjson").lines() {
            let v: Value = serde_json::from_str(line).unwrap();
            let features = v["features"].as_array().cloned().unwrap_or_default();
            for f in features.iter().chain(std::iter::once(&v["feature"])) {
                if f["pr"].is_object() {
                    states.push(parse_feature(f).unwrap().pull_request.unwrap().state);
                }
            }
        }
        assert!(states.contains(&PullRequestState::Open));
        assert!(states.contains(&PullRequestState::Merged));
    }
}
