//! cohorte-native-v4 FR-11…FR-13: the verbs Francois may relay, as argv.
//!
//! The contract's `CohorteAction` is the allow-list: any other verb is simply
//! not representable, so there is no code path from the frontend to a person-only
//! command except the confirmation PTY (`confirm.rs`).

use crate::ipc::{AppError, ErrorCode};
use serde::Deserialize;

/// FR-12.
pub const NOTE_MAX_BYTES: usize = 8 * 1024;
const TITLE_MAX_CHARS: usize = 300;
/// Each criterion is one argv element; an unbounded count could push the
/// command line past Windows' 32 767-character limit.
pub const CRITERIA_MAX: usize = 20;

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "verb", rename_all = "kebab-case")]
pub enum Action {
    Take {
        ticket: String,
    },
    Lead {
        ticket: String,
        note: String,
    },
    /// One variant for both cp1 and cp2 (serde cannot tag two variants with the
    /// same `verb`); the pairing of `cp` and `action` is validated in `argv`.
    Checkpoint {
        ticket: String,
        cp: String,
        action: String,
        #[serde(default)]
        note: Option<String>,
    },
    Autopilot {
        ticket: String,
    },
    /// cohorte-drive-control: `autopilot <t> --pause|--cancel|--resume`.
    /// Relayed (Cohorte does not hold these for a person); no note, no
    /// `--detach` — the command answers once the control is recorded / applied.
    Control {
        ticket: String,
        op: String,
    },
    TicketCreate {
        title: String,
        #[serde(default)]
        need: Option<String>,
        #[serde(default, rename = "type")]
        kind: Option<String>,
        #[serde(default)]
        criteria: Option<Vec<String>>,
        /// jira-cohorte-bridge FR-8 — both are `ticket create` flags.
        #[serde(default)]
        requester: Option<String>,
        #[serde(default)]
        priority: Option<String>,
        /// cohorte-run FR-4: the epic it joins, and what goes first.
        #[serde(default)]
        parent: Option<String>,
        #[serde(default, rename = "dependsOn")]
        depends_on: Option<Vec<String>>,
        /// cohorte-run FR-5 (cohorte ≥ 1.1.0): the issue it already is on the team's tracker.
        #[serde(default)]
        key: Option<String>,
    },
    /// cohorte-run FR-6: `run <epic|id…> --parallel N`. Started by `ticket_run::launch`: the verb has
    /// no `--detach`.
    Run {
        tickets: Vec<String>,
        #[serde(default)]
        parallel: Option<u64>,
    },
    /// cohorte-run FR-7: `run <key> --pause|--cancel|--resume`.
    RunControl {
        key: String,
        op: String,
    },
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Decision {
    Cp0 {
        ticket: String,
        to: String,
    },
    Cp1Abandon {
        ticket: String,
    },
    Cp2Abandon {
        ticket: String,
    },
    Cp3Abandon {
        ticket: String,
    },
    /// cohorte-abandon — the same `checkpoint <t> abandon`, from a feature with no open checkpoint:
    /// cohorte applies it in any phase (the frontend offers it before a merge only).
    Abandon {
        ticket: String,
    },
    Cp3Approve {
        ticket: String,
    },
    /// CP2 reframe: sends the feature back to the lead with the user's words.
    /// Person-only in cohorte (`bin/flow.js` relays only cp2
    /// continue|correct from a pipe), and `--note` is required by Cohorte.
    Cp2Reframe {
        ticket: String,
        note: String,
    },
    Merge {
        ticket: String,
    },
    TakeOver {
        ticket: String,
    },
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, msg)
}

/// A ticket id is passed as a positional argv element, so one that starts with
/// `-` would be read by Cohorte as a flag (`--driven`, `--detach`). Cohorte's
/// own ids are slugs.
pub fn check_ticket(id: &str) -> Result<&str, AppError> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if ok {
        Ok(id)
    } else {
        Err(invalid("That is not a valid ticket id."))
    }
}

/// FR-12: the user's own words, as ONE argv element — control characters
/// stripped except `\n` (so `\r`, ESC and NUL never reach a child), ≤ 8 KiB.
pub fn sanitize_note(note: &str) -> Result<String, AppError> {
    let cleaned: String = note
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    if cleaned.len() > NOTE_MAX_BYTES {
        return Err(invalid("The note is longer than 8 KiB."));
    }
    Ok(cleaned)
}

fn nonblank_note(note: &str) -> Result<String, AppError> {
    let n = sanitize_note(note)?;
    if n.trim().is_empty() {
        return Err(invalid("A note is required."));
    }
    Ok(n)
}

/// A single-line free-text field (a ticket title / criterion).
fn one_line(text: &str, what: &str) -> Result<String, AppError> {
    let flat: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string();
    if flat.is_empty() {
        return Err(invalid(format!("{what} is required.")));
    }
    if flat.chars().count() > TITLE_MAX_CHARS {
        return Err(invalid(format!("{what} is too long.")));
    }
    Ok(flat)
}

/// Free text bound to its flag as ONE argv element (`--note=<text>`), so text
/// that itself starts with `--` can never be read as a flag. Cohorte's
/// parser splits on the first `=` (multi-line values included).
fn bound(flag: &str, text: impl AsRef<str>) -> String {
    format!("{flag}={}", text.as_ref())
}

/// Tickets one run may name.
const RUN_TICKETS_MAX: usize = 50;
/// Each one in flight is a Claude session.
const PARALLEL_MAX: u64 = 8;

fn control_flag(op: &str) -> Result<&'static str, AppError> {
    match op {
        "pause" => Ok("--pause"),
        "cancel" => Ok("--cancel"),
        "resume" => Ok("--resume"),
        _ => Err(invalid("A control is pause, cancel or resume.")),
    }
}

/// The verb's argv *before* the common `--json --no-interactive --project`.
///
/// Driving verbs (`take`, `lead`, `checkpoint`, `autopilot`) carry `--detach`:
/// without it Cohorte drives the feature in the foreground until it rests on a
/// person, which outlives the 10 s spawn bound and would be killed mid-run.
pub fn argv(action: &Action) -> Result<Vec<String>, AppError> {
    let s = |v: &str| v.to_string();
    Ok(match action {
        Action::Take { ticket } => vec![s("take"), s(check_ticket(ticket)?), s("--detach")],
        Action::Autopilot { ticket } => {
            vec![s("autopilot"), s(check_ticket(ticket)?), s("--detach")]
        }
        Action::Control { ticket, op } => {
            vec![
                s("autopilot"),
                s(check_ticket(ticket)?),
                s(control_flag(op)?),
            ]
        }
        Action::Run { tickets, parallel } => {
            let n = parallel.unwrap_or(2);
            if tickets.is_empty() || tickets.len() > RUN_TICKETS_MAX {
                return Err(invalid(format!(
                    "A run takes an epic, or 1 to {RUN_TICKETS_MAX} tickets."
                )));
            }
            if !(1..=PARALLEL_MAX).contains(&n) {
                return Err(invalid(format!(
                    "A run drives 1 to {PARALLEL_MAX} tickets at once."
                )));
            }
            let mut v = vec![s("run")];
            for t in tickets {
                v.push(s(check_ticket(t)?));
            }
            v.extend([s("--parallel"), n.to_string()]);
            v
        }
        Action::RunControl { key, op } => {
            let key = super::ticket_run::check_key(key)?;
            vec![s("run"), s(key), s(control_flag(op)?)]
        }
        Action::Lead { ticket, note } => vec![
            s("lead"),
            s(check_ticket(ticket)?),
            bound("--note", nonblank_note(note)?),
            s("--detach"),
        ],
        Action::Checkpoint {
            ticket,
            cp,
            action,
            note,
        } => {
            let allowed: &[&str] = match cp.as_str() {
                "cp1" => &["approve", "correct"],
                // `reframe` is a person's decision (exit 5 from a
                // pipe): it goes through the confirmation PTY (`Decision::Cp2Reframe`).
                "cp2" => &["continue", "correct"],
                _ => return Err(invalid("Only CP1 and CP2 answers can be relayed.")),
            };
            if !allowed.contains(&action.as_str()) {
                return Err(invalid(format!("`{action}` is not a {cp} answer.")));
            }
            let mut v = vec![s("checkpoint"), s(check_ticket(ticket)?), action.clone()];
            // Every relayed answer carries the user's own words: Cohorte
            // refuses a pipe answer without `--note` and records it as the
            // developer's validation, so Francois never writes it for them.
            match note.as_deref().map(sanitize_note).transpose()? {
                Some(n) if !n.trim().is_empty() => v.push(bound("--note", n)),
                _ => return Err(invalid("A note is required.")),
            }
            v.push(s("--detach"));
            v
        }
        Action::TicketCreate {
            title,
            need,
            kind,
            criteria,
            requester,
            priority,
            parent,
            depends_on,
            key,
        } => {
            let mut v = vec![
                s("ticket"),
                s("create"),
                bound("--title", one_line(title, "A title")?),
                s("--status"),
                s("validate"),
            ];
            if let Some(n) = need.as_deref().filter(|n| !n.trim().is_empty()) {
                v.push(bound("--need", sanitize_note(n)?));
            }
            if let Some(k) = kind {
                if !["epic", "feature", "bug", "tech"].contains(&k.as_str()) {
                    return Err(invalid("The type must be epic, feature, bug or tech."));
                }
                v.extend([s("--type"), k.clone()]);
            }
            let criteria: Vec<&String> = criteria
                .iter()
                .flatten()
                .filter(|c| !c.trim().is_empty())
                .collect();
            if criteria.len() > CRITERIA_MAX {
                return Err(invalid(format!(
                    "At most {CRITERIA_MAX} acceptance criteria can be sent."
                )));
            }
            for c in criteria {
                v.push(bound("--criteria", one_line(c, "A criterion")?));
            }
            if let Some(r) = requester.as_deref().filter(|r| !r.trim().is_empty()) {
                v.push(bound("--requester", one_line(r, "A requester")?));
            }
            if let Some(p) = priority {
                if !["high", "medium", "low"].contains(&p.as_str()) {
                    return Err(invalid("The priority must be high, medium or low."));
                }
                v.extend([s("--priority"), p.clone()]);
            }
            if let Some(p) = parent {
                v.extend([s("--parent"), s(check_ticket(p)?)]);
            }
            for d in depends_on.iter().flatten() {
                v.extend([s("--depends-on"), s(check_ticket(d)?)]);
            }
            if let Some(k) = key {
                v.extend([s("--key"), s(check_ticket(k)?)]);
            }
            v
        }
    })
}

/// The person-only command for the confirmation PTY: `(argv incl. --project, shown)`.
/// No `--json` / `--no-interactive` (FR-14) — Cohorte must see a terminal.
///
/// `cp3-approve` and `merge` carry `--detach`: Cohorte applies the decision in
/// the foreground, then hands only what follows to a background drive, so the
/// PTY ends once the person's part is done instead of running the whole ship.
/// `cp2-reframe` does not: cohorte ignores `--detach` for a confirmed reframe
/// ("this decision runs here, in the foreground") and follows the lead's
/// re-framing turn in the PTY, so passing it would only mislead `shown`.
pub fn decision_argv(d: &Decision, root: &str) -> Result<(Vec<String>, String), AppError> {
    let s = |v: &str| v.to_string();
    let args = match d {
        Decision::Cp0 { ticket, to } => {
            if !["backlog", "rejected"].contains(&to.as_str()) {
                return Err(invalid("CP0 moves a ticket to backlog or rejected."));
            }
            vec![s("ticket"), s("move"), s(check_ticket(ticket)?), to.clone()]
        }
        Decision::Cp1Abandon { ticket }
        | Decision::Cp2Abandon { ticket }
        | Decision::Cp3Abandon { ticket }
        | Decision::Abandon { ticket } => {
            vec![s("checkpoint"), s(check_ticket(ticket)?), s("abandon")]
        }
        Decision::Cp3Approve { ticket } => {
            vec![
                s("checkpoint"),
                s(check_ticket(ticket)?),
                s("approve"),
                s("--detach"),
            ]
        }
        Decision::Cp2Reframe { ticket, note } => vec![
            s("checkpoint"),
            s(check_ticket(ticket)?),
            s("reframe"),
            bound("--note", nonblank_note(note)?),
        ],
        Decision::Merge { ticket } => vec![s("merge"), s(check_ticket(ticket)?), s("--detach")],
        Decision::TakeOver { ticket } => vec![s("take-over"), s(check_ticket(ticket)?)],
    };
    let shown = format!("cohorte {}", args.join(" "));
    let mut argv = args;
    argv.extend([s("--project"), root.to_string()]);
    Ok((argv, shown))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(v: serde_json::Value) -> Action {
        serde_json::from_value(v).expect("a contract action")
    }

    #[test]
    fn every_contract_action_maps_to_one_argv() {
        use serde_json::json;
        let cases = [
            (
                json!({"verb":"take","ticket":"T-1"}),
                vec!["take", "T-1", "--detach"],
            ),
            (
                json!({"verb":"autopilot","ticket":"T-1"}),
                vec!["autopilot", "T-1", "--detach"],
            ),
            (
                json!({"verb":"lead","ticket":"T-1","note":"go"}),
                vec!["lead", "T-1", "--note=go", "--detach"],
            ),
            (
                json!({"verb":"checkpoint","ticket":"T-1","cp":"cp2","action":"continue","note":"ok"}),
                vec!["checkpoint", "T-1", "continue", "--note=ok", "--detach"],
            ),
            (
                json!({"verb":"checkpoint","ticket":"T-1","cp":"cp1","action":"correct","note":"no"}),
                vec!["checkpoint", "T-1", "correct", "--note=no", "--detach"],
            ),
            (
                json!({"verb":"ticket-create","title":"A","need":"n","type":"bug","criteria":["x","y"]}),
                vec![
                    "ticket",
                    "create",
                    "--title=A",
                    "--status",
                    "validate",
                    "--need=n",
                    "--type",
                    "bug",
                    "--criteria=x",
                    "--criteria=y",
                ],
            ),
        ];
        for (json, want) in cases {
            assert_eq!(argv(&parse(json)).unwrap(), want);
        }
    }

    #[test]
    fn a_relayed_approve_or_continue_needs_the_users_own_words() {
        // Cohorte records the --note of a relayed answer as the developer's
        // validation: Francois never writes it for them.
        for (cp, action) in [("cp1", "approve"), ("cp2", "continue")] {
            for note in [serde_json::Value::Null, serde_json::json!("  ")] {
                let a = parse(serde_json::json!({"verb":"checkpoint","ticket":"T-1",
                    "cp":cp,"action":action,"note":note}));
                assert!(argv(&a).is_err(), "{cp} {action} {note}");
            }
            let a = parse(serde_json::json!({"verb":"checkpoint","ticket":"T-1",
                "cp":cp,"action":action,"note":"looks right, go"}));
            assert!(argv(&a)
                .unwrap()
                .contains(&"--note=looks right, go".to_string()));
        }
    }

    #[test]
    fn a_cp2_reframe_is_never_relayed() {
        // cohorte relays only cp1 approve|reply and cp2 continue|correct
        // from a pipe; a reframe is the person's (exit 5 → COHORTE_PERSON_ONLY).
        let e = argv(&parse(
            serde_json::json!({"verb":"checkpoint","ticket":"T-1",
            "cp":"cp2","action":"reframe","note":"narrow it"}),
        ))
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn a_cp2_reframe_decision_carries_the_users_words_without_detach() {
        let d = |v: serde_json::Value| serde_json::from_value::<Decision>(v).unwrap();
        use serde_json::json;
        let (argv, shown) = decision_argv(
            &d(json!({"kind":"cp2-reframe","ticket":"T-1","note":"narrow\r it\u{1b}"})),
            "/r",
        )
        .unwrap();
        // cohorte runs a confirmed reframe in the foreground whatever --detach
        // says, so it is not passed (the shown command stays what runs).
        assert_eq!(
            argv,
            [
                "checkpoint",
                "T-1",
                "reframe",
                "--note=narrow it",
                "--project",
                "/r"
            ]
        );
        assert_eq!(shown, "cohorte checkpoint T-1 reframe --note=narrow it");
        // free text that looks like a flag stays bound to --note
        let (argv, _) = decision_argv(
            &d(json!({"kind":"cp2-reframe","ticket":"T-1","note":"--detach"})),
            "/r",
        )
        .unwrap();
        assert!(argv.iter().any(|a| a == "--note=--detach"));
        assert!(!argv.iter().any(|a| a == "--detach"));
        // Cohorte refuses a reframe without words ("say what the lead should change")
        for blank in [" \n ", "", "\u{1b}"] {
            let e = decision_argv(
                &d(json!({"kind":"cp2-reframe","ticket":"T-1","note":blank})),
                "/r",
            )
            .unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput);
        }
        let missing: Result<Decision, _> =
            serde_json::from_value(json!({"kind":"cp2-reframe","ticket":"T-1"}));
        assert!(missing.is_err(), "the note is part of the decision");
        assert!(decision_argv(
            &d(json!({"kind":"cp2-reframe","ticket":"-x","note":"n"})),
            "/r"
        )
        .is_err());
    }

    #[test]
    fn criteria_are_capped_at_twenty() {
        let many = |n: usize| {
            serde_json::json!({"verb":"ticket-create","title":"t",
                "criteria": (0..n).map(|i| format!("c{i}")).collect::<Vec<_>>()})
        };
        assert!(argv(&parse(many(CRITERIA_MAX))).is_ok());
        let e = argv(&parse(many(CRITERIA_MAX + 1))).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn free_text_that_looks_like_a_flag_stays_bound_to_its_own() {
        use serde_json::json;
        let v = argv(&parse(
            json!({"verb":"lead","ticket":"T-1","note":"--detach"}),
        ))
        .unwrap();
        assert_eq!(v, ["lead", "T-1", "--note=--detach", "--detach"]);
        assert_eq!(v.iter().filter(|a| *a == "--detach").count(), 1);
        let v = argv(&parse(json!({"verb":"ticket-create","title":"--json",
            "need":"--driven","criteria":["--detach"]})))
        .unwrap();
        for want in ["--title=--json", "--need=--driven", "--criteria=--detach"] {
            assert!(v.iter().any(|a| a == want), "{want} in {v:?}");
        }
        assert!(!v
            .iter()
            .any(|a| a == "--detach" || a == "--driven" || a == "--json"));
    }

    #[test]
    fn invalid_pairings_and_ids_are_refused() {
        use serde_json::json;
        for bad in [
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp1","action":"continue"}),
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp2","action":"approve"}),
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp3","action":"approve"}),
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp2","action":"correct"}),
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp2","action":"reframe"}),
            json!({"verb":"checkpoint","ticket":"T-1","cp":"cp2","action":"reframe","note":" 
 "}),
            json!({"verb":"take","ticket":"--detach"}),
            json!({"verb":"take","ticket":"a b"}),
            json!({"verb":"take","ticket":""}),
            json!({"verb":"lead","ticket":"T-1","note":"   "}),
            json!({"verb":"ticket-create","title":"  "}),
            json!({"verb":"ticket-create","title":"t","type":"story"}),
            json!({"verb":"ticket-create","title":"t","priority":"urgent"}),
        ] {
            let e = argv(&parse(bad.clone()))
                .err()
                .unwrap_or_else(|| panic!("{bad}"));
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad}");
        }
    }

    /// jira-cohorte-bridge FR-8: cohorte takes `--requester` and `--priority` on
    /// `ticket create` (fixture `v1.0.1/ticket-create-jira.json` echoes both back). A blank
    /// requester is omitted; the requester is one bound argv element, so it cannot become a flag.
    #[test]
    fn ticket_create_sends_requester_and_priority_as_flags() {
        let v = argv(&parse(
            serde_json::json!({"verb":"ticket-create","title":"ORB-412 OAuth state retry",
            "type":"bug","requester":"Léa M.","priority":"high"}),
        ))
        .unwrap();
        assert_eq!(
            v,
            vec![
                "ticket",
                "create",
                "--title=ORB-412 OAuth state retry",
                "--status",
                "validate",
                "--type",
                "bug",
                "--requester=Léa M.",
                "--priority",
                "high",
            ]
        );
        let blank = argv(&parse(
            serde_json::json!({"verb":"ticket-create","title":"t","requester":"  "}),
        ))
        .unwrap();
        assert!(!blank.iter().any(|a| a.starts_with("--requester")));
    }

    #[test]
    fn a_verb_outside_the_allow_list_does_not_deserialize() {
        for v in ["merge", "accept", "take-over", "abandon"] {
            let r: Result<Action, _> =
                serde_json::from_value(serde_json::json!({"verb": v, "ticket": "T-1"}));
            assert!(r.is_err(), "{v} must not be representable as an action");
        }
    }

    #[test]
    fn notes_keep_newlines_drop_other_control_bytes_and_cap_at_8_kib() {
        assert_eq!(sanitize_note("a\nb\r\u{1b}[0m\u{0}c").unwrap(), "a\nb[0mc");
        assert!(sanitize_note(&"x".repeat(NOTE_MAX_BYTES)).is_ok());
        assert!(sanitize_note(&"x".repeat(NOTE_MAX_BYTES + 1)).is_err());
    }

    #[test]
    fn decisions_map_to_the_person_only_commands_without_json_flags() {
        let d = |v: serde_json::Value| serde_json::from_value::<Decision>(v).unwrap();
        use serde_json::json;
        let (argv, shown) =
            decision_argv(&d(json!({"kind":"cp3-approve","ticket":"T-1"})), "/r").unwrap();
        assert_eq!(
            argv,
            [
                "checkpoint",
                "T-1",
                "approve",
                "--detach",
                "--project",
                "/r"
            ]
        );
        assert_eq!(shown, "cohorte checkpoint T-1 approve --detach");
        for dec in [
            json!({"kind":"cp0","ticket":"T-1","to":"backlog"}),
            json!({"kind":"cp1-abandon","ticket":"T-1"}),
            json!({"kind":"cp2-abandon","ticket":"T-1"}),
            json!({"kind":"cp3-abandon","ticket":"T-1"}),
            json!({"kind":"abandon","ticket":"T-1"}),
            json!({"kind":"merge","ticket":"T-1"}),
            json!({"kind":"take-over","ticket":"T-1"}),
            json!({"kind":"cp2-reframe","ticket":"T-1","note":"n"}),
        ] {
            let (argv, _) = decision_argv(&d(dec.clone()), "/r").unwrap();
            assert!(
                !argv
                    .iter()
                    .any(|a| a == "--json" || a == "--no-interactive"),
                "{dec}: Cohorte must see a terminal"
            );
            assert_eq!(&argv[argv.len() - 2..], ["--project", "/r"]);
        }
        assert!(decision_argv(&d(json!({"kind":"cp0","ticket":"T-1","to":"done"})), "/r").is_err());
        // cohorte 1.0 has no acceptance: nothing can ask for one
        assert!(serde_json::from_value::<Decision>(
            json!({"kind":"accept","ticket":"T-1","verdict":"ok"})
        )
        .is_err());
        assert!(decision_argv(&d(json!({"kind":"merge","ticket":"-x"})), "/r").is_err());
    }

    // ---------- cohorte-run ----------

    #[test]
    fn a_run_is_an_epic_or_tickets_with_its_parallelism() {
        let a = |v: serde_json::Value| argv(&serde_json::from_value::<Action>(v).unwrap());
        use serde_json::json;
        assert_eq!(
            a(json!({"verb":"run","tickets":["billing"]})).unwrap(),
            ["run", "billing", "--parallel", "2"]
        );
        assert_eq!(
            a(json!({"verb":"run","tickets":["a","b"],"parallel":3})).unwrap(),
            ["run", "a", "b", "--parallel", "3"]
        );
        assert!(a(json!({"verb":"run","tickets":[]})).is_err());
        assert!(a(json!({"verb":"run","tickets":["--status"]})).is_err());
        assert!(a(json!({"verb":"run","tickets":["a"],"parallel":0})).is_err());
        assert!(a(json!({"verb":"run","tickets":["a"],"parallel":99})).is_err());
        assert_eq!(
            a(json!({"verb":"run-control","key":"a+b","op":"pause"})).unwrap(),
            ["run", "a+b", "--pause"]
        );
        assert!(a(json!({"verb":"run-control","key":"a","op":"status"})).is_err());
        assert!(a(json!({"verb":"run-control","key":"--x","op":"pause"})).is_err());
    }

    #[test]
    fn a_ticket_is_created_in_its_epic_after_what_it_depends_on() {
        let v = serde_json::json!({"verb":"ticket-create","title":"Send","type":"tech",
            "parent":"billing","dependsOn":["invoice-model","emails"],"key":"ORB-412"});
        let got = argv(&serde_json::from_value::<Action>(v).unwrap()).unwrap();
        assert_eq!(
            got[got.len() - 8..],
            [
                "--parent",
                "billing",
                "--depends-on",
                "invoice-model",
                "--depends-on",
                "emails",
                "--key",
                "ORB-412"
            ]
        );
        let bad = serde_json::json!({"verb":"ticket-create","title":"x","parent":"--json"});
        assert!(argv(&serde_json::from_value::<Action>(bad).unwrap()).is_err());
    }

    // ---------- cohorte-abandon ----------

    #[test]
    fn abandon_outside_a_checkpoint_is_the_same_person_only_checkpoint_abandon() {
        let d: Decision =
            serde_json::from_value(serde_json::json!({"kind":"abandon","ticket":"T-1"})).unwrap();
        assert_eq!(
            d,
            Decision::Abandon {
                ticket: "T-1".into()
            }
        );
        let (argv, shown) = decision_argv(&d, "/r").unwrap();
        assert_eq!(argv, ["checkpoint", "T-1", "abandon", "--project", "/r"]);
        assert_eq!(shown, "cohorte checkpoint T-1 abandon");
        let bad: Decision =
            serde_json::from_value(serde_json::json!({"kind":"abandon","ticket":"--detach"}))
                .unwrap();
        assert!(decision_argv(&bad, "/r").is_err());
    }

    // ---------- cohorte-drive-control ----------

    #[test]
    fn a_drive_control_maps_to_autopilot_with_its_flag_and_no_detach() {
        use serde_json::json;
        for (op, flag) in [
            ("pause", "--pause"),
            ("cancel", "--cancel"),
            ("resume", "--resume"),
        ] {
            let a = parse(json!({"verb":"control","ticket":"T-1","op":op}));
            assert_eq!(argv(&a).unwrap(), ["autopilot", "T-1", flag], "{op}");
        }
    }

    #[test]
    fn a_drive_control_refuses_other_ops_bad_ids_and_a_note() {
        use serde_json::json;
        for bad in [
            json!({"verb":"control","ticket":"T-1","op":"stop"}),
            json!({"verb":"control","ticket":"T-1","op":"--pause"}),
            json!({"verb":"control","ticket":"--detach","op":"pause"}),
        ] {
            let e = argv(&parse(bad.clone()))
                .err()
                .unwrap_or_else(|| panic!("{bad}"));
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad}");
        }
        // the contract carries no note: an extra field is not a way to send one
        let a = parse(json!({"verb":"control","ticket":"T-1","op":"resume","note":"go"}));
        assert!(!argv(&a).unwrap().iter().any(|x| x.starts_with("--note")));
    }
}
