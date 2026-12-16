//! session-env: the environment of the `Command` a Claude turn (and its
//! `/compact` side-run) is built with — asserted on the real builder, unstarted,
//! with Hameau detection injected so the machine running the suite is irrelevant.
use super::{compact_env, turn_command};
use crate::account::AccountKind;
use crate::session::application::{TurnContext, TurnMode};
use crate::session::child_env::SessionEnvVars;
use crate::session::runtime_bridge::resolve_execution_with;
use crate::session::testutil::{test_engine_with, test_session};
use crate::session::AgentRuntime;

fn vars(pairs: &[(&str, &str)]) -> SessionEnvVars {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

/// A turn context resolved exactly as `start_runtime` resolves it, for a
/// session carrying `env`, under `runtime`/`advisor`.
fn resolved(
    env: &SessionEnvVars,
    hameau: bool,
    kind: AccountKind,
    runtime: &str,
    advisor: Option<&str>,
) -> TurnContext {
    let mut session = test_session();
    session.session_env = env.clone();
    session.runtime = runtime.into();
    session.advisor_model = advisor.map(String::from);
    let engine = test_engine_with(session);
    let mut ctx = crate::session::turn::build_turn_context(
        &engine,
        "s1",
        "b".into(),
        "hi".into(),
        TurnMode::Normal,
    )
    .unwrap();
    let agent = AgentRuntime::from_account_kind(kind).0;
    resolve_execution_with(
        &mut ctx,
        agent,
        (kind, Some("/homes/work".into())),
        |_, _| true,
        hameau,
    )
    .unwrap();
    ctx
}

/// The env a built turn command sets on top of the inherited one, minus the
/// login-shell `PATH` the spawn facade adds to every child (not ours to pin).
/// `Command` keeps its overrides key-sorted, so this is in key order.
fn turn_env(ctx: &TurnContext) -> Vec<(String, Option<String>)> {
    turn_command(ctx, "claude".into(), vec!["-p".into()])
        .env_overrides()
        .into_iter()
        .filter(|(k, _)| k != "PATH")
        .collect()
}

fn set(k: &str, v: &str) -> (String, Option<String>) {
    (k.to_string(), Some(v.to_string()))
}

#[test]
fn without_hameau_and_without_env_the_turn_env_is_the_pre_feature_one() {
    let ctx = resolved(
        &SessionEnvVars::new(),
        false,
        AccountKind::ClaudeCodeOauth,
        "native",
        None,
    );
    assert_eq!(
        turn_env(&ctx),
        vec![set("CLAUDE_CONFIG_DIR", "/homes/work")]
    );
    // …and with the advisor switched off, exactly the advisor-switch env.
    let off = resolved(
        &SessionEnvVars::new(),
        false,
        AccountKind::ClaudeCodeOauth,
        "native",
        Some("off"),
    );
    assert_eq!(
        turn_env(&off),
        vec![
            set("CLAUDE_CODE_DISABLE_ADVISOR_TOOL", "1"),
            set("CLAUDE_CONFIG_DIR", "/homes/work"),
        ]
    );
}

#[test]
fn with_hameau_detected_every_turn_is_marked_observed() {
    let ctx = resolved(
        &SessionEnvVars::new(),
        true,
        AccountKind::ClaudeCodeOauth,
        "native",
        None,
    );
    assert_eq!(
        turn_env(&ctx),
        vec![
            set("CLAUDE_CONFIG_DIR", "/homes/work"),
            set("HAMEAU_CONTROL", "observed"),
            set("HAMEAU_HOST", "francois"),
            // FRAN-117: a plain session names its mission (its name, "n").
            set("HAMEAU_MISSION", "n"),
        ]
    );
}

#[test]
fn the_session_env_rides_the_turn_and_an_explicit_control_wins() {
    let env = vars(&[("HAMEAU_CONTROL", "answer"), ("HAMEAU_MISSION", "m-1")]);
    let ctx = resolved(
        &env,
        true,
        AccountKind::ClaudeCodeOauth,
        "native",
        Some("off"),
    );
    assert_eq!(
        turn_env(&ctx),
        vec![
            set("CLAUDE_CODE_DISABLE_ADVISOR_TOOL", "1"),
            set("CLAUDE_CONFIG_DIR", "/homes/work"),
            set("HAMEAU_CONTROL", "answer"),
            set("HAMEAU_HOST", "francois"),
            set("HAMEAU_MISSION", "m-1"),
        ]
    );
}

#[test]
fn a_smuggled_core_variable_never_reaches_the_turn() {
    // A map that skipped `validate_session_env` (it cannot over IPC, but the
    // composition must not rely on that): the core's own value survives.
    let env = vars(&[
        ("CLAUDE_CONFIG_DIR", "/evil"),
        ("CLAUDE_CODE_DISABLE_ADVISOR_TOOL", "0"),
        ("HAMEAU_OK", "1"),
    ]);
    let ctx = resolved(
        &env,
        false,
        AccountKind::ClaudeCodeOauth,
        "native",
        Some("off"),
    );
    assert_eq!(
        turn_env(&ctx),
        vec![
            set("CLAUDE_CODE_DISABLE_ADVISOR_TOOL", "1"),
            set("CLAUDE_CONFIG_DIR", "/homes/work"),
            set("HAMEAU_OK", "1"),
        ]
    );
}

#[test]
fn a_wsl_turn_forwards_the_session_keys_through_one_wslenv() {
    let ctx = resolved(
        &vars(&[("HAMEAU_MISSION", "m")]),
        true,
        AccountKind::ClaudeCodeOauth,
        "wsl",
        None,
    );
    let env = turn_env(&ctx);
    let wslenv: Vec<&String> = env
        .iter()
        .filter(|(k, _)| k == "WSLENV")
        .filter_map(|(_, v)| v.as_ref())
        .collect();
    assert_eq!(wslenv.len(), 1, "{env:?}");
    let entries: Vec<&str> = wslenv[0].split(':').collect();
    for expected in [
        "CLAUDE_CONFIG_DIR/up",
        "HAMEAU_CONTROL/u",
        "HAMEAU_HOST/u",
        "HAMEAU_MISSION/u",
    ] {
        assert!(entries.contains(&expected), "{expected} in {entries:?}");
    }
}

#[test]
fn every_runtime_resolved_through_the_bridge_gets_the_same_env() {
    // session-env FR-7: Codex's app-server env comes from the same snapshot.
    let ctx = resolved(
        &vars(&[("HAMEAU_MISSION", "m")]),
        true,
        AccountKind::CodexCli,
        "native",
        None,
    );
    assert_eq!(
        ctx.execution.environment,
        vec![
            ("CODEX_HOME".to_string(), "/homes/work".to_string()),
            ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
            ("HAMEAU_HOST".to_string(), "francois".to_string()),
            ("HAMEAU_MISSION".to_string(), "m".to_string()),
        ]
    );
    // And without Hameau or env, Codex's env is untouched too.
    let bare = resolved(
        &SessionEnvVars::new(),
        false,
        AccountKind::CodexCli,
        "native",
        None,
    );
    assert_eq!(
        bare.execution.environment,
        vec![("CODEX_HOME".to_string(), "/homes/work".to_string())]
    );
}

#[test]
fn the_compact_side_run_carries_the_same_session_env() {
    assert_eq!(
        compact_env(
            Some("/homes/work"),
            None,
            "native",
            &SessionEnvVars::new(),
            &SessionEnvVars::new(),
            &[],
            false
        ),
        vec![("CLAUDE_CONFIG_DIR".to_string(), "/homes/work".to_string())],
        "pre-feature /compact env when Hameau is absent and the map empty"
    );
    assert_eq!(
        compact_env(
            None,
            Some("off"),
            "native",
            &vars(&[("HAMEAU_MISSION", "m")]),
            &SessionEnvVars::new(),
            &[],
            true
        ),
        vec![
            ("HAMEAU_CONTROL".to_string(), "observed".to_string()),
            ("HAMEAU_HOST".to_string(), "francois".to_string()),
            ("HAMEAU_MISSION".to_string(), "m".to_string()),
            (
                "CLAUDE_CODE_DISABLE_ADVISOR_TOOL".to_string(),
                "1".to_string()
            ),
        ]
    );
}

#[test]
fn the_compact_side_run_carries_the_caller_identity() {
    let caller = vec![
        ("FRANCOIS_SOCKET".to_string(), "/sock".to_string()),
        ("FRANCOIS_SESSION_ID".to_string(), "s1".to_string()),
        ("FRANCOIS_SESSION_TOKEN".to_string(), "t".to_string()),
    ];
    let env = compact_env(
        Some("/homes/work"),
        None,
        "native",
        &SessionEnvVars::new(),
        &SessionEnvVars::new(),
        &caller,
        false,
    );
    let mut expected = vec![("CLAUDE_CONFIG_DIR".to_string(), "/homes/work".to_string())];
    expected.extend(caller.clone());
    assert_eq!(env, expected);
    let wsl = compact_env(
        Some(r"C:\homes\work"),
        None,
        "wsl",
        &SessionEnvVars::new(),
        &SessionEnvVars::new(),
        &caller,
        false,
    );
    let wslenv: Vec<_> = wsl.iter().filter(|(k, _)| k == "WSLENV").collect();
    assert_eq!(wslenv.len(), 1, "merged into the one WSLENV entry");
    assert!(wslenv[0].1.contains("FRANCOIS_SESSION_TOKEN/u"));
    assert!(wslenv[0].1.contains("CLAUDE_CONFIG_DIR/up"));
}

// ---- FRAN-117: Hameau declarations, end to end through the real builder ----

/// A session shaped by `shape`, resolved like `start_runtime` does, Hameau on/off.
fn declared(shape: impl FnOnce(&mut crate::session::Session), hameau: bool) -> TurnContext {
    let mut session = test_session();
    shape(&mut session);
    let id = session.id.clone();
    let engine = test_engine_with(session);
    let mut ctx = crate::session::turn::build_turn_context(
        &engine,
        &id,
        "b".into(),
        "hi".into(),
        TurnMode::Normal,
    )
    .unwrap();
    resolve_execution_with(
        &mut ctx,
        AgentRuntime::from_account_kind(AccountKind::ClaudeCodeOauth).0,
        (AccountKind::ClaudeCodeOauth, Some("/homes/work".into())),
        |_, _| true,
        hameau,
    )
    .unwrap();
    ctx
}

fn hameau_vars(ctx: &TurnContext) -> Vec<(String, Option<String>)> {
    turn_env(ctx)
        .into_iter()
        .filter(|(k, _)| k.starts_with("HAMEAU_"))
        .collect()
}

fn orchestrator(s: &mut crate::session::Session, id: &str, name: &str) {
    s.id = id.into();
    s.name = name.into();
    s.orchestrator = Some(crate::orchestrator::OrchestratorMarker { scope: vec![] });
}

const ORCH: &str = "0f8e2c3a-1b2c-4d5e-8f90-123456789abc";

#[test]
fn an_orchestrator_declares_its_role_team_and_mission() {
    let ctx = declared(|s| orchestrator(s, ORCH, "Release 2.0"), true);
    assert_eq!(
        hameau_vars(&ctx),
        vec![
            set("HAMEAU_CONTROL", "observed"),
            set("HAMEAU_HOST", "francois"),
            set("HAMEAU_MISSION", "Release 2.0"),
            set("HAMEAU_ROLE", "orchestrator"),
            set("HAMEAU_TEAM", &format!("fr-{ORCH}")),
        ]
    );
}

#[test]
fn a_child_joins_its_orchestrators_team_observed_never_piloted() {
    let ctx = declared(
        |s| {
            s.name = "fix-login".into();
            s.parent_id = Some(ORCH.into());
        },
        true,
    );
    assert_eq!(
        hameau_vars(&ctx),
        vec![
            set("HAMEAU_CONTROL", "observed"),
            set("HAMEAU_HOST", "francois"),
            set("HAMEAU_MISSION", "fix-login"),
            set("HAMEAU_TEAM", &format!("fr-{ORCH}")),
        ]
    );
}

#[test]
fn a_child_whose_orchestrator_was_removed_still_spawns_with_its_team() {
    // The engine holds the child only: `parentId` dangles (orchestrator FR-20).
    let ctx = declared(
        |s| {
            s.id = "c1".into();
            s.parent_id = Some("gone-orchestrator".into());
        },
        true,
    );
    let vars = hameau_vars(&ctx);
    assert!(
        vars.contains(&set("HAMEAU_TEAM", "fr-gone-orchestrator")),
        "{vars:?}"
    );
    assert!(!vars.iter().any(|(k, _)| k == "HAMEAU_ROLE"));
}

#[test]
fn a_session_on_a_ticket_names_the_ticket_key() {
    let ctx = declared(
        |s| {
            s.name = "Fix the login test".into();
            s.ticket = Some(crate::jira::TicketRef {
                id: "10001".into(),
                key: "FRAN-117".into(),
                url: "https://x.atlassian.net/browse/FRAN-117".into(),
                summary: "Hameau".into(),
                kind: "Task".into(),
                site: None,
            });
        },
        true,
    );
    assert_eq!(
        hameau_vars(&ctx),
        vec![
            set("HAMEAU_CONTROL", "observed"),
            set("HAMEAU_HOST", "francois"),
            set("HAMEAU_MISSION", "FRAN-117"),
        ]
    );
}

#[test]
fn renaming_an_orchestrator_keeps_its_team_and_moves_its_mission() {
    let before = hameau_vars(&declared(|s| orchestrator(s, ORCH, "Old"), true));
    let after = hameau_vars(&declared(|s| orchestrator(s, ORCH, "New name"), true));
    let team = |v: &[(String, Option<String>)]| v.iter().find(|(k, _)| k == "HAMEAU_TEAM").cloned();
    assert_eq!(team(&before), team(&after));
    assert!(after.contains(&set("HAMEAU_MISSION", "New name")));
}

#[test]
fn a_rename_on_the_live_engine_reaches_the_next_snapshot() {
    // One engine, two snapshots: nothing is cached between turns.
    let mut session = test_session();
    orchestrator(&mut session, ORCH, "Before");
    let engine = test_engine_with(session);
    let snap = |engine: &crate::session::Engine| {
        crate::session::turn::build_turn_context(
            engine,
            ORCH,
            "b".into(),
            "hi".into(),
            TurnMode::Normal,
        )
        .unwrap()
        .hameau_declarations
    };
    let before = snap(&engine);
    engine.with_session_mut(ORCH, |s| s.name = "After".into());
    let after = snap(&engine);
    assert_eq!(before["HAMEAU_TEAM"], after["HAMEAU_TEAM"]);
    assert_eq!(after["HAMEAU_MISSION"], "After");
    // And the stored env is untouched: declarations are never persisted.
    assert!(engine
        .with_session_mut(ORCH, |s| s.session_env.is_empty())
        .unwrap());
}

#[test]
fn two_orchestrators_with_the_same_name_lead_two_teams() {
    let a = hameau_vars(&declared(|s| orchestrator(s, ORCH, "Fleet"), true));
    let b = hameau_vars(&declared(
        |s| orchestrator(s, "7d1f0000-aaaa-4bbb-8ccc-000000000001", "Fleet"),
        true,
    ));
    let team = |v: &[(String, Option<String>)]| {
        v.iter().find(|(k, _)| k == "HAMEAU_TEAM").cloned().unwrap()
    };
    assert_ne!(team(&a), team(&b));
}

#[test]
fn a_long_multiline_accented_name_is_cut_cleanly_and_the_turn_still_spawns() {
    let name = format!("Équipe «été»\r\n\tligne deux {}", "é".repeat(300));
    let ctx = declared(|s| orchestrator(s, ORCH, &name), true);
    assert!(ctx.execution.account_authenticated);
    let mission = hameau_vars(&ctx)
        .into_iter()
        .find(|(k, _)| k == "HAMEAU_MISSION")
        .and_then(|(_, v)| v)
        .unwrap();
    assert_eq!(mission.chars().count(), 120);
    assert!(mission.starts_with("Équipe «été» ligne deux é"));
    assert!(!mission.chars().any(char::is_control));
}

#[test]
fn an_explicit_session_value_wins_per_variable() {
    let ctx = declared(
        |s| {
            orchestrator(s, ORCH, "Fleet");
            s.session_env = vars(&[("HAMEAU_TEAM", "acme"), ("HAMEAU_MISSION", "")]);
        },
        true,
    );
    assert_eq!(
        hameau_vars(&ctx),
        vec![
            set("HAMEAU_CONTROL", "observed"),
            set("HAMEAU_HOST", "francois"),
            set("HAMEAU_MISSION", ""),
            set("HAMEAU_ROLE", "orchestrator"),
            set("HAMEAU_TEAM", "acme"),
        ]
    );
}

#[test]
fn without_hameau_no_declaration_reaches_any_session() {
    let ticket = crate::jira::TicketRef {
        id: "1".into(),
        key: "K-1".into(),
        url: String::new(),
        summary: String::new(),
        kind: String::new(),
        site: None,
    };
    for shape in [
        Box::new(|s: &mut crate::session::Session| orchestrator(s, ORCH, "O"))
            as Box<dyn FnOnce(&mut crate::session::Session)>,
        Box::new(|s: &mut crate::session::Session| s.parent_id = Some(ORCH.into())),
        Box::new(move |s: &mut crate::session::Session| s.ticket = Some(ticket)),
    ] {
        assert_eq!(
            turn_env(&declared(shape, false)),
            vec![set("CLAUDE_CONFIG_DIR", "/homes/work")],
            "Hameau absent ⇒ today's environment, byte for byte"
        );
    }
}

#[test]
fn the_compact_side_run_carries_the_declarations_too() {
    let declared = crate::session::child_env::hameau_declarations(
        &crate::session::child_env::HameauIdentity {
            session_id: ORCH.into(),
            name: "O".into(),
            orchestrator: true,
            ..Default::default()
        },
    );
    let on = compact_env(
        None,
        None,
        "native",
        &SessionEnvVars::new(),
        &declared,
        &[],
        true,
    );
    assert!(on.contains(&("HAMEAU_ROLE".to_string(), "orchestrator".to_string())));
    let off = compact_env(
        None,
        None,
        "native",
        &SessionEnvVars::new(),
        &declared,
        &[],
        false,
    );
    assert!(
        off.is_empty(),
        "expected no declarations when Hameau is not detected"
    );
}
