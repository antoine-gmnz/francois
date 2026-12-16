//! jira-epic-cohorte FR-24 – FR-26, FR-30, FR-32 (EP-5): `jira_epic_start` and `jira_epic_refresh`.
//!
//! They live in `session` because they create and edit an orchestrator, and `jira` never names
//! `session`. What they ask of Jira is `jira::commands::read_epic` / `epic_brief`; what they decide
//! is `jira::epic_start`, pure.
//!
//! Order of `jira_epic_start`: the CLI can leave the user's rules out (FR-30), the epic read again
//! (FR-24), not conducted yet, the chosen tickets checked, then every ticket read for the first
//! message — all before anything is created. The *conducted* check runs again right before the
//! creation, under a lock, so that two clicks cannot start two orchestrators for one epic.

use super::orchestrator::create_orchestrator;
use crate::ipc::{AppError, ErrorCode, IpcResult};
use crate::jira::epic_start::{self, check_choice, conducted};
use crate::orchestrator::ticket::EpicSnapshot;
use crate::orchestrator::{
    fleet, ChildDefaults, OrchestratorConfig, OrchestratorCreateInput, OrchestratorLimits,
    OrchestratorSessionPick,
};
use crate::session::Engine;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, State};

/// FR-24: an epic's fleet holds at most 32 steps, its budget is the modal's default.
const MAX_SESSIONS: u32 = 32;
const TOKEN_BUDGET: u64 = 3_000_000;

/// One start at a time, from the second *conducted* check to the session's creation.
static STARTING: Mutex<()> = Mutex::new(());

/// FR-30: the flag `orchestrator::turn::NO_SETTING_SOURCES` needs. A CLI whose help does not name
/// it cannot leave the user's rules out, and the start is refused: never a silent fallback to them.
pub(crate) fn cli_can_drop_setting_sources(help: &str) -> bool {
    help.contains("--setting-sources")
}

fn unsupported(version: Option<String>) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraEpicCliUnsupported,
        "This Claude Code cannot run an epic's orchestrator without your own permission rules. \
Update it (claude update) and start again.",
        json!({ "version": version }),
    )
}

/// The installed `claude`, asked for its help and its version. Nothing is sent to a model.
fn check_cli() -> Result<(), AppError> {
    let run = |arg: &str| {
        crate::process_util::spawn("claude")
            .arg(arg)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    let help = run("--help").unwrap_or_default();
    if cli_can_drop_setting_sources(&help) {
        return Ok(());
    }
    let version = run("--version").and_then(|v| v.split_whitespace().next().map(str::to_string));
    Err(unsupported(version))
}

/// FR-24: the projects of the chosen tickets, in the order they come.
fn scope_of(snapshot: &EpicSnapshot) -> Vec<String> {
    let mut scope: Vec<String> = Vec::new();
    for c in snapshot.children.iter().filter(|c| c.chosen) {
        if let Some(p) = &c.project_id {
            if !scope.contains(p) {
                scope.push(p.clone());
            }
        }
    }
    scope
}

/// FR-24: what `orchestrator_create` would be given. `childDefaults` are the form's own, which no
/// ticket step reads; `askBeforeSpawning` is always on.
pub(crate) fn config_for(
    snapshot: EpicSnapshot,
    max_parallel: u32,
    cost_budget_usd: Option<f64>,
) -> OrchestratorConfig {
    OrchestratorConfig {
        goal: epic_start::goal(&snapshot.epic),
        scope: scope_of(&snapshot),
        limits: OrchestratorLimits {
            max_parallel,
            max_sessions: MAX_SESSIONS,
            token_budget: TOKEN_BUDGET,
            cost_budget_usd,
        },
        child_defaults: ChildDefaults {
            model_id: None,
            permission_mode: "auto".into(),
            worktree: true,
            allow_git: false,
            base_ref: None,
        },
        ask_before_spawning: true,
        epic: Some(snapshot),
    }
}

/// francois:jira:epicStart — `JiraEpicStartInput` → `SessionMeta`.
#[allow(clippy::too_many_arguments)] // reason: the contract's flat wire, one arg per field
#[tauri::command(async)]
pub fn jira_epic_start(
    app: AppHandle,
    engine: State<'_, Engine>,
    key: String,
    site: Option<String>,
    tickets: Vec<String>,
    name: String,
    model_id: Option<String>,
    account_id: Option<String>,
    max_parallel: Option<u32>,
    cost_budget_usd: Option<f64>,
) -> IpcResult<Value> {
    let run = || -> Result<(OrchestratorCreateInput, crate::ticket_ref::TicketRef, String), AppError> {
        check_cli()?;
        let detail = crate::jira::read_epic(&app, &key, site.as_deref())?;
        if let Some(by) = &detail.conducted_by {
            return Err(conducted(by));
        }
        check_choice(&detail, &tickets)?;
        let snapshot = epic_start::snapshot(&detail, &tickets, crate::ids::now_ms());
        let mut input = OrchestratorCreateInput {
            name,
            session: OrchestratorSessionPick {
                model_id,
                account_id,
                effort: None,
                runtime: None,
            },
            // D4: 2 in parallel by default.
            config: config_for(snapshot, max_parallel.unwrap_or(2), cost_budget_usd),
        };
        // The name, the limits and the scope are checked before the tickets are read one by one.
        let known = crate::project::known_ids(&app);
        let live = engine.live_session_names();
        let live: Vec<&str> = live.iter().map(String::as_str).collect();
        input.name = super::orchestrator_validate::validate_epic_create(
            &input,
            &|id| known.contains(id),
            &live,
        )?;
        let brief = crate::jira::epic_brief(&app, &detail, &tickets);
        Ok((input, detail.ticket, brief))
    };
    let (input, epic, brief) = match run() {
        Ok(v) => v,
        Err(e) => return e.into(),
    };
    let _one = STARTING.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(by) = crate::jira::conducted_by(&app, &epic) {
        return conducted(&by).into();
    }
    // `SessionMeta.ticket` stays unset: it would turn the four Jira writes on (FR-24).
    create_orchestrator(&app, &engine, input, Some(epic), brief)
}

/// francois:jira:epicRefresh — `JiraEpicRefreshInput { orchestratorId }` → `EpicSnapshot` (FR-32).
/// Read with the account the epic's site and project resolve to now; an error leaves the snapshot
/// as it was. Nothing is sent to the orchestrator and nothing is planned.
#[tauri::command(async)]
pub fn jira_epic_refresh(
    app: AppHandle,
    engine: State<'_, Engine>,
    orchestrator_id: String,
) -> IpcResult<Value> {
    refresh(&app, &engine, &orchestrator_id)
        .and_then(|s| {
            serde_json::to_value(s).map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))
        })
        .into()
}

fn refresh(app: &AppHandle, engine: &Engine, id: &str) -> Result<EpicSnapshot, AppError> {
    let config = super::orchestrator::config_in_engine(engine, id)?;
    let Some(old) = config.epic else {
        return Err(AppError::new(
            ErrorCode::OrchNotOrchestrator,
            "this orchestrator conducts no Jira epic",
        ));
    };
    let detail = crate::jira::read_epic(app, &old.epic.key, Some(&old.site))?;
    let mut written: Option<EpicSnapshot> = None;
    engine.with_session_mut(id, |s| {
        let Some(f) = s.fleet.as_mut() else {
            return;
        };
        let planned = fleet::planned_tickets(&f.steps, &old.site);
        if let Some(epic) = f.config.epic.as_mut() {
            *epic = epic_start::refreshed(epic, &detail, &planned, crate::ids::now_ms());
            written = Some(epic.clone());
        }
    });
    let snapshot = written
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound, "the orchestrator is gone"))?;
    crate::session::persist(app, engine);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::ticket::testutil::epic_config;

    #[test]
    fn the_cli_must_name_the_flag_that_drops_the_users_settings() {
        assert!(cli_can_drop_setting_sources(
            "  --setting-sources <sources>   Comma-separated list of setting sources"
        ));
        assert!(!cli_can_drop_setting_sources("  --settings <file-or-json>"));
        assert!(!cli_can_drop_setting_sources(""));
        let e = unsupported(Some("1.0.0".into()));
        assert_eq!(e.code, ErrorCode::JiraEpicCliUnsupported);
        assert_eq!(e.detail.unwrap()["version"], "1.0.0");
    }

    /// Canary against the installed CLI (EP-5 pinned 2.1.345): skipped where there is none, so a CI
    /// runner without `claude` stays green. It only asks for `--help`.
    #[test]
    fn the_installed_cli_still_names_the_flag() {
        let Ok(out) = crate::process_util::spawn("claude").arg("--help").output() else {
            eprintln!("FR-30 canary skipped: no `claude` on PATH");
            return;
        };
        if !out.status.success() {
            eprintln!("FR-30 canary skipped: `claude --help` failed");
            return;
        }
        assert!(cli_can_drop_setting_sources(&String::from_utf8_lossy(
            &out.stdout
        )));
    }

    #[test]
    fn an_epics_config_asks_before_spawning_with_its_projects_as_scope() {
        let mut snap = epic_config().epic.unwrap();
        let mut second = snap.children[0].clone();
        second.ticket.key = "ORB-2".into();
        second.project_id = Some("p2".into());
        let mut unchosen = second.clone();
        unchosen.project_id = Some("p9".into());
        unchosen.chosen = false;
        snap.children.push(second);
        snap.children.push(unchosen);
        let c = config_for(snap, 2, Some(50.0));
        assert_eq!(c.scope, ["p1", "p2"]);
        assert!(c.ask_before_spawning);
        assert_eq!(
            (c.limits.max_parallel, c.limits.max_sessions),
            (2, MAX_SESSIONS)
        );
        assert_eq!(c.limits.cost_budget_usd, Some(50.0));
        assert!(c.goal.starts_with("Conduct the epic ORB-400 · "));
        assert!(c.epic.is_some());
        // The FR-2 ladder accepts it as it is.
        let input = OrchestratorCreateInput {
            name: "orb-400".into(),
            session: OrchestratorSessionPick::default(),
            config: c,
        };
        let known = ["p1".to_string(), "p2".to_string()];
        super::super::orchestrator_validate::validate_epic_create(
            &input,
            &|id| known.iter().any(|k| k == id),
            &[],
        )
        .unwrap();
    }
}
