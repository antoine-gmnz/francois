//! orchestrator FR-1..FR-3: `orchestrator_create` and `orchestrator_config`.
//!
//! The wire is flat (`ipc('orchestrator_create', { name, session, config })`), and
//! each part arrives as raw JSON on purpose: a typed arg would make Tauri REJECT
//! the invoke on `session.cwd` or a missing key, while the contract wants a
//! resolved `INVALID_INPUT { field }`. Everything is parsed here, by hand.

use super::orchestrator_validate::validate_create;
use crate::ipc::{err, ok, AppError, ErrorCode, IpcResult};
use crate::orchestrator::prompt::ScopeProject;
use crate::orchestrator::{
    field_err, DecideInput, EditPlanInput, OrchestratorConfig, OrchestratorCreateInput,
    OrchestratorMarker, OrchestratorSessionPick,
};
use crate::session::{do_send, uuid, Engine, SendSource};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

/// What `create_session_impl` needs on top of a plain create. For an
/// orchestrator (`orchestrator_create`): the id its scratch directory is named
/// after and its kind (FR-1, FR-3). For a child (the fleet pump, FR-12/FR-19):
/// only `parent_id`, which a webview must never be able to set.
pub(crate) struct CreatePreset {
    pub id: Option<String>,
    pub kind: Option<(OrchestratorMarker, OrchestratorConfig)>,
    pub parent_id: Option<String>,
    /// jira-tickets FR-19: the ticket `jira_start` creates the session for.
    /// Like `parent_id`, only the core sets it — never `session_create`.
    pub ticket: Option<crate::jira::TicketRef>,
}

/// FR-2: `true` when a live session already carries `name`.
pub(crate) fn name_taken<'a>(mut live: impl Iterator<Item = &'a str>, name: &str) -> bool {
    live.any(|n| n == name)
}

fn parse_part<T: DeserializeOwned>(raw: Option<Value>, field: &str) -> Result<T, AppError> {
    let raw = raw.ok_or_else(|| field_err(field, "missing"))?;
    serde_json::from_value(raw).map_err(|e| field_err(field, &e.to_string()))
}

/// Names the offending key of `session` (FR-3: only four keys are accepted;
/// `cwd`/`permissionMode`/`profile`/`systemPrompt` are the core's).
fn parse_session(raw: Option<Value>) -> Result<OrchestratorSessionPick, AppError> {
    if let Some(Value::Object(map)) = &raw {
        const OK: [&str; 4] = ["modelId", "accountId", "effort", "runtime"];
        if let Some(key) = map.keys().find(|k| !OK.contains(&k.as_str())) {
            return Err(field_err(
                &format!("session.{key}"),
                "that key is the core's, not the caller's, for an orchestrator",
            ));
        }
    }
    parse_part(raw, "session")
}

pub(crate) fn parse_create(
    name: Option<Value>,
    session: Option<Value>,
    config: Option<Value>,
) -> Result<OrchestratorCreateInput, AppError> {
    Ok(OrchestratorCreateInput {
        name: parse_part(name, "name")?,
        session: parse_session(session)?,
        config: parse_part(config, "config")?,
    })
}

/// FR-3: `<appDataDir>/orchestrators/<sessionId>/`, empty, outside every repo.
pub(crate) fn scratch_dir(data_dir: &Path, session_id: &str) -> PathBuf {
    data_dir.join("orchestrators").join(session_id)
}

#[tauri::command(async)]
pub fn orchestrator_create(
    app: AppHandle,
    engine: State<'_, Engine>,
    name: Option<Value>,
    session: Option<Value>,
    config: Option<Value>,
) -> IpcResult<Value> {
    // 1. Everything that can be refused without touching disk or the engine.
    let input = match parse_create(name, session, config) {
        Ok(i) => i,
        Err(e) => return e.into(),
    };
    let goal = input.config.goal.clone();
    create_orchestrator(&app, &engine, input, None, goal)
}

/// FR-2 – FR-4 once the input is parsed: validation, the account, the scratch directory, the
/// session, then `first_message` as its first turn. `epic`: the marker of an epic's orchestrator
/// (`jira_epic_start`), whose config carries the snapshot.
pub(crate) fn create_orchestrator(
    app: &AppHandle,
    engine: &Engine,
    input: OrchestratorCreateInput,
    epic: Option<crate::ticket_ref::TicketRef>,
    first_message: String,
) -> IpcResult<Value> {
    let app = app.clone();
    let known = crate::project::known_ids(&app);
    let live = engine.live_session_names();
    let live: Vec<&str> = live.iter().map(String::as_str).collect();
    // Amended FR-2: `config.epic` only through `jira_epic_start`, which read the epic.
    let validate = if epic.is_some() {
        super::orchestrator_validate::validate_epic_create
    } else {
        validate_create
    };
    let name = match validate(&input, &|id| known.contains(id), &live) {
        Ok(n) => n,
        Err(e) => return e.into(),
    };
    // 2. The account: it must exist (ACCOUNT_NOT_FOUND) and speak Claude Code.
    let account_id = match crate::account::resolve_new_session_account(
        &app,
        input.session.account_id.as_deref(),
    ) {
        Ok(id) => id,
        Err(e) => return e.into(),
    };
    if crate::account::kind_of(&app, &account_id) != crate::account::AccountKind::ClaudeCodeOauth {
        return field_err(
            "session.accountId",
            "an orchestrator needs a Claude Code account",
        )
        .into();
    }
    // 3. Only now the first write: the scratch directory.
    let Ok(data_dir) = app.path().app_data_dir() else {
        return err(ErrorCode::Internal, "no application data directory");
    };
    let id = uuid();
    let dir = scratch_dir(&data_dir, &id);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return err(
            ErrorCode::Internal,
            format!("could not create the orchestrator's directory: {e}"),
        );
    }
    let preset = CreatePreset {
        id: Some(id.clone()),
        kind: Some((
            OrchestratorMarker {
                scope: input.config.scope.clone(),
                epic,
            },
            input.config,
        )),
        parent_id: None,
        ticket: None,
    };
    let created = crate::session::create_session_impl(
        app.clone(),
        engine,
        dir.to_string_lossy().into_owned(),
        Some(name),
        input.session.model_id,
        input.session.effort,
        Some(crate::orchestrator::PERMISSION_MODE.into()),
        input.session.runtime,
        Some(false),
        None, // no projectId: it is listed under every project of its scope (FR-28)
        Some(account_id),
        None,
        None, // no systemPrompt
        None,
        None, // no profile
        None,
        None,
        None,
        None,
        None,
        Some(preset),
    );
    if matches!(created, IpcResult::Err { .. }) {
        let _ = std::fs::remove_dir_all(&dir); // nothing created
        return created;
    }
    // FR-4: the goal is the first user turn (an epic's: its composed message, jira-epic-cohorte
    // FR-26). `Skill` sends it raw — a goal starting with `/` must not be taken for a slash command.
    let _ = do_send(&app, &id, first_message, uuid(), SendSource::Skill);
    created
}

/// FR-1/§5: `SESSION_NOT_FOUND` for an unknown id, `ORCH_NOT_ORCHESTRATOR` for
/// a plain session.
pub(crate) fn config_in_engine(
    engine: &Engine,
    orchestrator_id: &str,
) -> Result<OrchestratorConfig, AppError> {
    match engine.with_session(orchestrator_id, |s| s.orchestrator_config().cloned()) {
        None => Err(AppError::new(ErrorCode::SessionNotFound, "no such session")),
        Some(None) => Err(AppError::new(
            ErrorCode::OrchNotOrchestrator,
            "that session is not an orchestrator",
        )),
        Some(Some(config)) => Ok(config),
    }
}

/// FR-27: the refusal every verb answers with for a fixed key.
pub(crate) fn fixed_setting(key: &str) -> AppError {
    field_err(
        key,
        "an orchestrator's permission mode, git switch and response mode are fixed",
    )
}

/// FR-27: an orchestrator's `permissionMode`, `allowGit` and `responseMode` are
/// fixed at creation; `session_updateSettings` naming any of them is refused.
pub(crate) fn refuse_fixed_settings(
    patch: &crate::session::SessionSettingsPatch,
) -> Result<(), AppError> {
    for (present, key) in [
        (patch.permission_mode.is_some(), "permissionMode"),
        (patch.allow_git.is_some(), "allowGit"),
        (patch.response_mode.is_some(), "responseMode"),
    ] {
        if present {
            return Err(fixed_setting(key));
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn orchestrator_config(engine: State<'_, Engine>, orchestrator_id: String) -> IpcResult<Value> {
    match config_in_engine(&engine, &orchestrator_id) {
        Ok(c) => ok(serde_json::to_value(c).unwrap_or(Value::Null)),
        Err(e) => e.into(),
    }
}

/// The installed gate, or `INTERNAL` before setup has run.
fn installed_gate(
    app: &AppHandle,
) -> Result<std::sync::Arc<crate::orchestrator::gate::OrchestratorGate>, AppError> {
    crate::session::gate_of(app)
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "the spawn gate is not installed"))
}

/// The flat wire's parts as one typed input; a part that does not parse is
/// `INVALID_INPUT { field }` rather than Tauri rejecting the invoke.
fn parse_input<T: DeserializeOwned>(parts: &[(&str, Option<Value>)]) -> Result<T, AppError> {
    let mut obj = serde_json::Map::new();
    for (key, v) in parts {
        if let Some(v) = v.clone().filter(|v| !v.is_null()) {
            obj.insert((*key).to_string(), v);
        }
    }
    serde_json::from_value(Value::Object(obj)).map_err(|e| {
        let field = parts
            .iter()
            .map(|(k, _)| *k)
            .find(|k| e.to_string().contains(k))
            .unwrap_or("input");
        field_err(field, &e.to_string())
    })
}

/// FR-10 `orchestrator_editPlan` → `SpawnPlan`.
#[tauri::command(async)]
pub fn orchestrator_edit_plan(
    app: AppHandle,
    request_id: Option<Value>,
    steps: Option<Value>,
) -> IpcResult<Value> {
    let run = || -> Result<Value, AppError> {
        let input: EditPlanInput = parse_input(&[("requestId", request_id), ("steps", steps)])?;
        let plan = installed_gate(&app)?.edit_plan(input)?;
        Ok(serde_json::to_value(plan).unwrap_or(Value::Null))
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// FR-9/FR-13 `orchestrator_decide` → `SpawnRequestState`.
#[tauri::command(async)]
pub fn orchestrator_decide(
    app: AppHandle,
    request_id: Option<Value>,
    decision: Option<Value>,
    reason: Option<Value>,
) -> IpcResult<Value> {
    let run = || -> Result<Value, AppError> {
        let input: DecideInput = parse_input(&[
            ("requestId", request_id),
            ("decision", decision),
            ("reason", reason),
        ])?;
        let state = installed_gate(&app)?.decide(input)?;
        Ok(serde_json::to_value(state).unwrap_or(Value::Null))
    };
    match run() {
        Ok(v) => ok(v),
        Err(e) => e.into(),
    }
}

/// The args to add to the turn of `session_id`: empty for a plain session. A
/// scope project that left the registry since creation is simply not offered.
/// jira-epic-cohorte FR-30: an epic's orchestrator whose fleet is missing runs no turn — it would
/// otherwise run with the user's own setting sources.
pub(crate) fn turn_args_for(
    app: &AppHandle,
    engine: &Engine,
    session_id: &str,
) -> Result<Vec<String>, AppError> {
    turn_args_of(engine, session_id, |config| {
        config
            .scope
            .iter()
            .filter_map(|id| crate::project::name_and_root(app, id).ok())
            .map(|(name, root)| ScopeProject { name, root })
            .collect()
    })
}

fn turn_args_of(
    engine: &Engine,
    session_id: &str,
    scope: impl FnOnce(&crate::orchestrator::OrchestratorConfig) -> Vec<ScopeProject>,
) -> Result<Vec<String>, AppError> {
    let Some((epic, config)) = engine.with_session(session_id, |s| {
        (s.is_epic_orchestrator(), s.orchestrator_config().cloned())
    }) else {
        return Ok(Vec::new());
    };
    let Some(config) = config else {
        if epic {
            return Err(AppError::new(
                ErrorCode::Internal,
                "This epic's orchestrator lost its fleet: it cannot run a turn.",
            ));
        }
        return Ok(Vec::new());
    };
    let scope = scope(&config);
    Ok(crate::orchestrator::turn::extra_args(&config, &scope))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::config;
    use crate::session::testutil::{test_engine_with, test_session};
    use serde_json::json;

    fn parts() -> (Option<Value>, Option<Value>, Option<Value>) {
        (
            Some(json!("conductor")),
            Some(json!({"modelId": "m", "effort": "high"})),
            Some(serde_json::to_value(config()).unwrap()),
        )
    }

    fn field_of(e: AppError) -> String {
        assert_eq!(e.code, ErrorCode::InvalidInput);
        e.detail.unwrap()["field"].as_str().unwrap().to_string()
    }

    #[test]
    fn parse_create_accepts_the_contract_shape() {
        let (n, s, c) = parts();
        let i = parse_create(n, s, c).unwrap();
        assert_eq!(i.name, "conductor");
        assert_eq!(i.session.model_id.as_deref(), Some("m"));
        assert_eq!(i.config, config());
    }

    #[test]
    fn the_cores_own_session_keys_are_invalid_input_naming_the_key() {
        for key in [
            "cwd",
            "permissionMode",
            "profile",
            "systemPrompt",
            "allowGit",
        ] {
            let (n, _, c) = parts();
            let s = Some(json!({ key: "x" }));
            let e = parse_create(n, s, c).unwrap_err();
            assert_eq!(field_of(e), format!("session.{key}"));
        }
    }

    #[test]
    fn a_malformed_or_missing_part_resolves_to_invalid_input_with_its_field() {
        let (_, s, c) = parts();
        assert_eq!(
            field_of(parse_create(Some(json!(3)), s, c).unwrap_err()),
            "name"
        );
        let (n, s, _) = parts();
        assert_eq!(field_of(parse_create(n, s, None).unwrap_err()), "config");
        let (n, s, _) = parts();
        let bad = Some(json!({"goal": "g"}));
        assert_eq!(field_of(parse_create(n, s, bad).unwrap_err()), "config");
        let (n, _, c) = parts();
        assert_eq!(field_of(parse_create(n, None, c).unwrap_err()), "session");
    }

    #[test]
    fn edit_and_decide_inputs_parse_from_the_flat_wire() {
        let e: EditPlanInput = parse_input(&[
            ("requestId", Some(json!("r"))),
            (
                "steps",
                Some(json!([{ "name": "a", "task": "t", "projectId": "p",
                "modelId": "m", "permissionMode": "default", "worktree": false, "after": [] }])),
            ),
        ])
        .unwrap();
        assert_eq!(e.request_id, "r");
        assert_eq!(e.steps[0].project_id, "p");
        let d: DecideInput = parse_input(&[
            ("requestId", Some(json!("r"))),
            ("decision", Some(json!("deny"))),
            ("reason", None),
        ])
        .unwrap();
        assert_eq!(d.reason, None);
        let bad = parse_input::<DecideInput>(&[
            ("requestId", Some(json!("r"))),
            ("decision", Some(json!("maybe"))),
        ])
        .unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidInput);
        let missing =
            parse_input::<EditPlanInput>(&[("requestId", Some(json!("r"))), ("steps", None)])
                .unwrap_err();
        assert_eq!(field_of(missing), "steps");
    }

    /// An epic orchestrator whose fleet did not load (`parse_record` turned a serde error into
    /// "no fleet"), the marker alone saying what it is.
    fn epic_without_a_fleet() -> Engine {
        let mut s = test_session();
        s.orchestrator = Some(crate::orchestrator::OrchestratorMarker {
            scope: vec![],
            epic: Some(crate::orchestrator::ticket::testutil::ticket_ref("ORB-400")),
        });
        test_engine_with(s)
    }

    /// FR-30: no silent fallback to the user's setting sources.
    #[test]
    fn an_epic_orchestrator_without_its_fleet_runs_no_turn() {
        let engine = epic_without_a_fleet();
        let e = turn_args_of(&engine, "s1", |_| Vec::new()).unwrap_err();
        assert_eq!(e.code, ErrorCode::Internal);
    }

    #[test]
    fn the_marker_alone_makes_it_an_epic_so_always_allow_stays_refused() {
        let engine = epic_without_a_fleet();
        assert_eq!(
            engine.with_session("s1", |s| s.is_epic_orchestrator()),
            Some(true)
        );
        let e =
            super::super::decisions::refuse_remembered_on_an_epic(&engine, "s1", true).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn an_epic_with_its_fleet_carries_no_setting_sources_and_a_plain_session_nothing() {
        let mut s = test_session();
        s.orchestrator = Some(crate::orchestrator::OrchestratorMarker {
            scope: vec![],
            epic: None,
        });
        let s = s.into_orchestrator(
            crate::orchestrator::OrchestratorMarker {
                scope: vec![],
                epic: None,
            },
            crate::orchestrator::ticket::testutil::epic_config(),
        );
        let args = turn_args_of(&test_engine_with(s), "s1", |_| Vec::new()).unwrap();
        assert!(args.iter().any(|a| a == "--setting-sources="));
        let plain = test_engine_with(test_session());
        assert!(turn_args_of(&plain, "s1", |_| Vec::new())
            .unwrap()
            .is_empty());
        assert!(turn_args_of(&plain, "gone", |_| Vec::new())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn scratch_dir_is_orchestrators_slash_the_session_id_under_app_data() {
        let d = scratch_dir(Path::new("/data"), "abc");
        assert_eq!(d, Path::new("/data").join("orchestrators").join("abc"));
    }

    #[test]
    fn name_taken_is_an_exact_match() {
        assert!(name_taken(["a", "b"].into_iter(), "b"));
        assert!(!name_taken(["a", "b"].into_iter(), "c"));
    }

    #[test]
    fn config_is_fetched_by_id_and_refused_for_plain_or_unknown_sessions() {
        let orch = test_session().into_orchestrator(
            OrchestratorMarker {
                scope: config().scope,
                epic: None,
            },
            config(),
        );
        let engine = test_engine_with(orch);
        assert_eq!(config_in_engine(&engine, "s1").unwrap(), config());
        assert_eq!(
            config_in_engine(&engine, "nope").unwrap_err().code,
            ErrorCode::SessionNotFound
        );
        let plain = test_engine_with(test_session());
        assert_eq!(
            config_in_engine(&plain, "s1").unwrap_err().code,
            ErrorCode::OrchNotOrchestrator
        );
    }
}
