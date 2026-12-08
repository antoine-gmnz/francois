use super::*;
use serde_json::json;

#[test]
fn missing_native_account_keeps_saved_identity_and_anchor_across_repeated_load_save() {
    let known_accounts = HashSet::from(["default".to_string()]);
    let mut records = vec![
        json!({"id":"claude", "name":"Saved Claude", "cwd":"/repo", "agentRuntime":"claude-code", "protocol":"anthropic", "accountId":"removed-claude", "claudeSessionId":"opaque-claude-thread", "responseMode":"default", "responseModeSent":"default"}),
        json!({"id":"codex", "name":"Saved Codex", "cwd":"/repo", "agentRuntime":"codex", "protocol":"openai", "accountId":"removed-codex", "claudeSessionId":"opaque-codex-thread", "responseMode":"default", "responseModeSent":"default"}),
    ];
    for _ in 0..2 {
        let engine = Engine::default();
        load_session_records(&engine, records, &HashSet::new(), &known_accounts);
        for (id, account, runtime, anchor) in [
            (
                "claude",
                "removed-claude",
                AgentRuntime::ClaudeCode,
                "opaque-claude-thread",
            ),
            (
                "codex",
                "removed-codex",
                AgentRuntime::Codex,
                "opaque-codex-thread",
            ),
        ] {
            engine
                .with_session(id, |s| {
                    assert_eq!(s.account_id, account);
                    assert_eq!(s.agent_runtime, runtime);
                    assert_eq!(s.claude_session_id.as_deref(), Some(anchor));
                    assert_eq!(s.response_mode_sent, Some(ResponseMode::Default));
                    assert!(s.runtime_owner.is_none());
                    assert!(s.running_context.is_none());
                    assert!(s.current.is_none());
                    assert_eq!(s.next_generation, 0);
                    assert_eq!(s.settings_revision, 0);
                })
                .unwrap();
        }
        records = persisted_session_records(&engine);
    }
}

#[test]
fn absent_legacy_account_still_migrates_to_builtin_default() {
    let engine = Engine::default();
    load_session_records(
        &engine,
        vec![json!({"id":"legacy", "name":"Old", "cwd":"/repo", "claudeSessionId":"old-thread"})],
        &HashSet::new(),
        &HashSet::new(),
    );
    engine
        .with_session("legacy", |s| {
            assert_eq!(s.account_id, "default");
            assert_eq!(s.agent_runtime, AgentRuntime::ClaudeCode);
            assert_eq!(s.claude_session_id.as_deref(), Some("old-thread"));
        })
        .unwrap();
}

#[test]
fn unusable_native_account_fields_keep_documented_absent_normalization() {
    for runtime in ["claude-code", "codex"] {
        for account in [
            None,
            Some(json!("")),
            Some(json!("   ")),
            Some(Value::Null),
            Some(json!(42)),
        ] {
            let mut record = json!({"id":"native", "name":"Saved", "cwd":"/repo", "agentRuntime":runtime, "claudeSessionId":"opaque-anchor"});
            if let Some(account) = account {
                record["accountId"] = account;
            }
            let engine = Engine::default();
            load_session_records(&engine, vec![record], &HashSet::new(), &HashSet::new());
            engine
                .with_session("native", |s| {
                    assert_eq!(s.account_id, "default");
                    assert_eq!(s.claude_session_id.as_deref(), Some("opaque-anchor"));
                })
                .unwrap();
        }
    }
}

#[test]
fn explicit_native_account_references_are_not_trimmed_or_replaced() {
    for account in ["default", "existing", " removed-with-spaces "] {
        let engine = Engine::default();
        let record = json!({"id":"native", "name":"Saved", "cwd":"/repo", "agentRuntime":"codex", "protocol":"openai", "accountId":account, "claudeSessionId":"opaque-anchor"});
        let known = HashSet::from(["default".into(), "existing".into()]);
        load_session_records(&engine, vec![record], &HashSet::new(), &known);
        assert_eq!(
            engine
                .with_session("native", |s| s.account_id.clone())
                .as_deref(),
            Some(account)
        );
        assert_eq!(persisted_session_records(&engine)[0]["accountId"], account);
    }
}

#[test]
fn surviving_legacy_runtimes_keep_their_existing_account_resolution() {
    let engine = Engine::default();
    let records = ["grok", "francois"].map(|runtime| json!({"id":runtime, "name":runtime, "cwd":"/repo", "agentRuntime":runtime, "protocol":"openai", "accountId":"removed"}));
    load_session_records(&engine, records.into(), &HashSet::new(), &HashSet::new());
    for id in ["grok", "francois"] {
        assert_eq!(
            engine.with_session(id, |s| s.account_id.clone()).as_deref(),
            Some("default")
        );
    }
}

#[test]
fn advisor_model_round_trips_and_unknown_values_load_as_inherited() {
    for advisor in ["off", "sonnet", "opus", "fable"] {
        let engine = Engine::default();
        let record = json!({"id":"s", "name":"n", "cwd":"/repo", "advisorModel":advisor});
        load_session_records(&engine, vec![record], &HashSet::new(), &HashSet::new());
        assert_eq!(
            engine
                .with_session("s", |s| s.advisor_model.clone())
                .flatten()
                .as_deref(),
            Some(advisor)
        );
        assert_eq!(
            persisted_session_records(&engine)[0]["advisorModel"],
            advisor
        );
    }
    for bad in [
        json!("haiku"),
        json!(""),
        json!("OFF"),
        json!(42),
        Value::Null,
    ] {
        let engine = Engine::default();
        let record = json!({"id":"s", "name":"n", "cwd":"/repo", "advisorModel":bad});
        load_session_records(&engine, vec![record], &HashSet::new(), &HashSet::new());
        assert_eq!(
            engine.with_session("s", |s| s.advisor_model.clone()),
            Some(None)
        );
    }
}

/// session-env FR-4/FR-5: a session's env survives quit/reopen verbatim, so
/// a resumed turn gets the same variables; a pre-feature record (no `env` key)
/// loads with none and writes none back; a tampered record keeps only the
/// allow-listed, well-formed entries.
#[test]
fn session_env_round_trips_and_old_records_load_without_one() {
    let engine = Engine::default();
    let record = json!({"id":"s", "name":"n", "cwd":"/repo", "claudeSessionId":"thread",
        "env": {"HAMEAU_CONTROL": "answer", "HAMEAU_MISSION": "m-1"}});
    load_session_records(&engine, vec![record], &HashSet::new(), &HashSet::new());
    let loaded = engine.with_session("s", |s| s.session_env.clone()).unwrap();
    assert_eq!(
        loaded.into_iter().collect::<Vec<_>>(),
        vec![
            ("HAMEAU_CONTROL".to_string(), "answer".to_string()),
            ("HAMEAU_MISSION".to_string(), "m-1".to_string()),
        ]
    );
    let saved = persisted_session_records(&engine);
    assert_eq!(
        saved[0]["env"],
        json!({"HAMEAU_CONTROL": "answer", "HAMEAU_MISSION": "m-1"})
    );
    // …and a resumed turn's context carries it.
    let ctx = crate::session::turn::build_turn_context(
        &engine,
        "s",
        "b".into(),
        "t".into(),
        crate::session::application::TurnMode::Normal,
    )
    .unwrap();
    assert_eq!(
        ctx.session_env.get("HAMEAU_MISSION").map(String::as_str),
        Some("m-1")
    );
    assert_eq!(ctx.resume.as_deref(), Some("thread"));

    let old = Engine::default();
    load_session_records(
        &old,
        vec![json!({"id":"o", "name":"n", "cwd":"/repo"})],
        &HashSet::new(),
        &HashSet::new(),
    );
    assert!(old.with_session("o", |s| s.session_env.is_empty()).unwrap());
    let rec = &persisted_session_records(&old)[0];
    assert!(rec.get("env").is_none(), "omit-not-null: {rec}");

    let tampered = Engine::default();
    load_session_records(
        &tampered,
        vec![json!({"id":"t", "name":"n", "cwd":"/repo",
            "env": {"PATH": "/evil", "CLAUDE_CONFIG_DIR": "/evil", "HAMEAU_OK": "1", "HAMEAU_N": 2}})],
        &HashSet::new(),
        &HashSet::new(),
    );
    assert_eq!(
        tampered
            .with_session("t", |s| s.session_env.clone())
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>(),
        vec![("HAMEAU_OK".to_string(), "1".to_string())]
    );
}

/// orchestrator-session FR-2 + cli-companion FR-28 (mirrored): the config and
/// the parent survive quit/reopen verbatim; a pre-feature record loads with
/// neither and writes neither back; a malformed config loads as "not an
/// orchestrator" instead of costing the session its record.
#[test]
fn orchestrator_config_and_parent_round_trip_and_old_records_load_without_them() {
    let config = json!({
        "goal": "ship 0.47", "scope": ["p1", "p2"],
        "limits": { "maxParallel": 4, "maxSessions": 8, "tokenBudget": null },
        "childDefaults": { "model": "opus", "worktree": true, "allowGit": false },
        "askBeforeSpawn": true, "allowNested": false
    });
    let engine = Engine::default();
    load_session_records(
        &engine,
        vec![
            json!({"id":"o", "name":"orch", "cwd":"/repo", "orchestrator": config}),
            json!({"id":"c", "name":"child", "cwd":"/repo", "parentSessionId": "o"}),
            json!({"id":"d", "name":"dangling", "cwd":"/repo", "parentSessionId": "gone"}),
        ],
        &HashSet::new(),
        &HashSet::new(),
    );
    assert_eq!(engine.orchestrator_config("o").unwrap().scope, ["p1", "p2"]);
    assert_eq!(engine.parent_of("c").as_deref(), Some("o"));
    assert_eq!(engine.parent_of("d").as_deref(), Some("gone"));
    let saved = persisted_session_records(&engine);
    let by_id = |id: &str| saved.iter().find(|r| r["id"] == id).unwrap().clone();
    assert_eq!(by_id("o")["orchestrator"], config);
    assert!(by_id("o").get("parentSessionId").is_none());
    assert_eq!(by_id("c")["parentSessionId"], json!("o"));
    assert!(by_id("c").get("orchestrator").is_none());

    let old = Engine::default();
    load_session_records(
        &old,
        vec![
            json!({"id":"x", "name":"n", "cwd":"/repo"}),
            json!({"id":"y", "name":"n", "cwd":"/repo", "orchestrator": {"goal": 3}}),
        ],
        &HashSet::new(),
        &HashSet::new(),
    );
    assert_eq!(old.orchestrator_lookup("x"), Some(None));
    assert_eq!(old.orchestrator_lookup("y"), Some(None));
    assert_eq!(old.parent_of("x"), None);
}
