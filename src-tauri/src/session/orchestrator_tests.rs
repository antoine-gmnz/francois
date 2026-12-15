//! orchestrator FR-1/FR-4/FR-27 against the session engine: the seams
//! `orchestrator::commands` relies on, tested where `Session` is visible.
use super::testutil::{fake_accounts, test_engine_with, test_session};
use super::*;
use crate::ipc::ErrorCode;
use crate::orchestrator::testutil::config;
use crate::orchestrator::OrchestratorMarker;

fn orchestrator_session() -> crate::session::Session {
    test_session().into_orchestrator(
        OrchestratorMarker {
            scope: config().scope,
            epic: None,
        },
        config(),
    )
}

#[test]
fn a_created_orchestrator_is_marked_auto_mode_projectless_and_gitless() {
    // The Session `create_session_impl` builds, then stamps with the preset.
    let meta = orchestrator_session().meta(&fake_accounts());
    assert_eq!(meta.orchestrator.unwrap().scope, config().scope);
    assert_eq!(meta.permission_mode, "auto");
    assert!(meta.project_id.is_none() && !meta.allow_git);
    // The config is NOT inlined in the meta (FR-1).
    let j = serde_json::to_string(&orchestrator_session().meta(&fake_accounts())).unwrap();
    assert!(!j.contains("ship it") && !j.contains("maxParallel"));
}

#[test]
fn update_settings_refuses_the_three_fixed_keys_on_an_orchestrator() {
    use crate::session::commands::update_settings_in_engine;
    let engine = test_engine_with(orchestrator_session());
    let accounts = fake_accounts();
    for patch in [
        SessionSettingsPatch {
            permission_mode: Some("acceptEdits".into()),
            ..Default::default()
        },
        SessionSettingsPatch {
            allow_git: Some(true),
            ..Default::default()
        },
        SessionSettingsPatch {
            response_mode: Some("concise".into()),
            ..Default::default()
        },
    ] {
        let Err(e) = update_settings_in_engine(&engine, &accounts, "s1", &patch, &[]) else {
            panic!("must be refused");
        };
        assert_eq!(e.code, ErrorCode::InvalidInput);
        let field = e.detail.unwrap()["field"].as_str().unwrap().to_string();
        assert!(["permissionMode", "allowGit", "responseMode"].contains(&field.as_str()));
    }
    // …but a rename still goes through, and a plain session keeps all of them.
    let rename = SessionSettingsPatch {
        name: Some("renamed".into()),
        ..Default::default()
    };
    assert!(update_settings_in_engine(&engine, &accounts, "s1", &rename, &[]).is_ok());
    let plain = test_engine_with(test_session());
    let git = SessionSettingsPatch {
        allow_git: Some(true),
        ..Default::default()
    };
    assert!(update_settings_in_engine(&plain, &accounts, "s1", &git, &[]).is_ok());
}

/// FR-4: the appended prompt is real (positive control) and is in NO
/// payload an orchestrator's meta or `session.meta` event can carry.
#[test]
fn the_prompt_text_is_in_the_argv_and_in_no_meta_or_event_payload() {
    const SENTINEL: &str = "You are the Orchestrator of a Francois fleet";
    let scope = [crate::orchestrator::prompt::ScopeProject {
        name: "orbit".into(),
        root: "/w/orbit".into(),
    }];
    let args = crate::orchestrator::turn::extra_args(&config(), &scope);
    assert!(
        args.iter().any(|a| a.contains(SENTINEL)),
        "positive control"
    );
    let accounts = fake_accounts();
    let meta = orchestrator_session().meta(&accounts);
    let event = SessionEvent::Meta { meta: meta.clone() };
    for payload in [
        serde_json::to_string(&meta).unwrap(),
        serde_json::to_string(&event).unwrap(),
        serde_json::to_string(
            &crate::session::commands::config_in_engine(
                &test_engine_with(orchestrator_session()),
                "s1",
            )
            .unwrap(),
        )
        .unwrap(),
    ] {
        assert!(!payload.contains(SENTINEL));
        assert!(!payload.contains("Never edit"));
    }
}

#[test]
fn the_switch_verbs_refuse_an_orchestrator_and_still_serve_a_plain_session() {
    use crate::session::commands::{
        switch_permission_mode_in_engine, switch_response_mode_in_engine,
    };
    let accounts = fake_accounts();
    let engine = test_engine_with(orchestrator_session());
    let field = |e: crate::ipc::AppError| {
        assert_eq!(e.code, ErrorCode::InvalidInput);
        e.detail.unwrap()["field"].as_str().unwrap().to_string()
    };
    let Err(e) = switch_permission_mode_in_engine(&engine, &accounts, "s1", "acceptEdits") else {
        panic!("must be refused");
    };
    assert_eq!(field(e), "permissionMode");
    let Err(e) = switch_response_mode_in_engine(&engine, &accounts, "s1", ResponseMode::Concise)
    else {
        panic!("must be refused");
    };
    assert_eq!(field(e), "responseMode");
    engine
        .with_session("s1", |s| {
            assert_eq!(s.permission_mode, "auto");
            assert_eq!(s.response_mode, ResponseMode::Default);
        })
        .unwrap();
    let plain = test_engine_with(test_session());
    assert!(switch_permission_mode_in_engine(&plain, &accounts, "s1", "plan").is_ok());
    assert!(switch_response_mode_in_engine(&plain, &accounts, "s1", ResponseMode::Concise).is_ok());
}
