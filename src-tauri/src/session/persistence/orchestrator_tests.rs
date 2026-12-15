//! orchestrator FR-19/FR-23/FR-24 through the real load/save path.
use super::*;
use crate::orchestrator::persist::PersistedFleet;
use crate::orchestrator::testutil::{config, step};
use crate::orchestrator::{FleetStepState, OrchestratorMarker};
use serde_json::json;

fn base(id: &str) -> Value {
    json!({"id": id, "name": "n", "cwd": "/repo"})
}

fn load(records: Vec<Value>) -> Engine {
    let engine = Engine::default();
    load_session_records(&engine, records, &HashSet::new(), &HashSet::new());
    engine
}

#[test]
fn a_record_without_the_new_fields_loads_and_writes_none_of_them() {
    let record = base("plain");
    let engine = load(vec![record]);
    engine
        .with_session("plain", |s| {
            assert!(s.parent_id.is_none() && s.orchestrator.is_none() && s.fleet.is_none());
        })
        .unwrap();
    let saved = persisted_session_records(&engine);
    let obj = saved[0].as_object().unwrap();
    for key in ["parentId", "orchestrator", "fleet"] {
        assert!(!obj.contains_key(key), "{key} must be omitted, not null");
    }
}

#[test]
fn a_record_with_the_fields_and_unknown_extra_keys_loads() {
    let fleet = PersistedFleet {
        config: config(),
        paused: false,
        steps: vec![step(1, FleetStepState::Done, Some("c1"))],
    };
    let mut o = base("orch");
    o["orchestrator"] = json!({"scope": ["p1"], "futureKey": 1});
    o["fleet"] = serde_json::to_value(&fleet).unwrap();
    o["fleet"]["futureKey"] = json!({"x": 1});
    o["somethingFromTheFuture"] = json!(true);
    let mut c = base("c1");
    c["parentId"] = json!("orch");
    let engine = load(vec![o, c]);
    engine
        .with_session("orch", |s| {
            assert_eq!(
                s.orchestrator,
                Some(OrchestratorMarker {
                    scope: vec!["p1".into()],
                    epic: None,
                })
            );
            assert_eq!(s.fleet.as_ref().unwrap().steps.len(), 1);
            assert!(s.parent_id.is_none());
        })
        .unwrap();
    engine
        .with_session("c1", |s| assert_eq!(s.parent_id.as_deref(), Some("orch")))
        .unwrap();
}

#[test]
fn parent_marker_and_fleet_round_trip_through_save_and_load() {
    let fleet = PersistedFleet {
        config: config(),
        paused: true,
        steps: vec![step(1, FleetStepState::Queued, None)],
    };
    let mut o = base("orch");
    o["orchestrator"] = json!({"scope": ["p1", "p2"]});
    o["fleet"] = serde_json::to_value(&fleet).unwrap();
    let mut c = base("c1");
    c["parentId"] = json!("orch");
    let first = load(vec![o, c]);
    let saved = persisted_session_records(&first);
    let second = load(saved.clone());
    let again = persisted_session_records(&second);
    for id in ["orch", "c1"] {
        let pick = |v: &Vec<Value>| v.iter().find(|r| r["id"] == id).unwrap().clone();
        assert_eq!(pick(&saved), pick(&again));
    }
    let orch = saved.iter().find(|r| r["id"] == "orch").unwrap();
    assert_eq!(orch["orchestrator"]["scope"], json!(["p1", "p2"]));
    assert_eq!(orch["fleet"]["config"]["goal"], "ship it");
    let child = saved.iter().find(|r| r["id"] == "c1").unwrap();
    assert_eq!(child["parentId"], "orch");
}

#[test]
fn after_a_restart_the_fleet_is_paused_active_steps_failed_children_keep_their_parent() {
    let fleet = PersistedFleet {
        config: config(),
        paused: false,
        steps: vec![
            step(1, FleetStepState::Active, Some("c1")),
            step(2, FleetStepState::Queued, None),
            step(3, FleetStepState::Done, Some("c3")),
        ],
    };
    let mut o = base("orch");
    o["orchestrator"] = json!({"scope": ["p1"]});
    o["fleet"] = serde_json::to_value(&fleet).unwrap();
    let mut c = base("c1");
    c["parentId"] = json!("orch");
    let engine = load(vec![o, c]);

    let saved = persisted_session_records(&engine);
    let orch = saved.iter().find(|r| r["id"] == "orch").unwrap();
    assert_eq!(orch["fleet"]["paused"], true);
    assert_eq!(orch["fleet"]["steps"][0]["state"], "failed");
    assert_eq!(orch["fleet"]["steps"][0]["error"]["code"], "INTERNAL");
    assert_eq!(orch["fleet"]["steps"][1]["state"], "queued");
    assert_eq!(orch["fleet"]["steps"][2]["state"], "done");
    // FR-23: a pending plan and the meters are never on disk.
    let text = orch["fleet"].to_string();
    assert!(!text.contains("pending") && !text.contains("meters"));
    let child = saved.iter().find(|r| r["id"] == "c1").unwrap();
    assert_eq!(child["parentId"], "orch");
}

/// orchestrator FR-4: the appended prompt text is argv-only — absent from the
/// persisted record (the goal and limits are there, the prompt is not), and
/// `extraArgs` never picks up the orchestrator's per-turn args.
#[test]
fn the_appended_prompt_and_turn_args_are_never_persisted() {
    use crate::orchestrator::prompt::ScopeProject;
    const SENTINEL: &str = "You are the Orchestrator of a Francois fleet";
    let args = crate::orchestrator::turn::extra_args(
        &config(),
        &[ScopeProject {
            name: "orbit".into(),
            root: "/w/orbit".into(),
        }],
    );
    assert!(
        args.iter().any(|a| a.contains(SENTINEL)),
        "positive control"
    );
    let engine = Engine::default();
    let s = crate::session::testutil::test_session().into_orchestrator(
        OrchestratorMarker {
            scope: config().scope,
            epic: None,
        },
        config(),
    );
    engine.sessions_guard().insert(s.id.clone(), s);
    let saved = persisted_session_records(&engine);
    let text = serde_json::to_string(&saved).unwrap();
    assert!(text.contains("ship it"), "the config (goal) IS persisted");
    assert!(!text.contains(SENTINEL) && !text.contains("Never edit"));
    assert!(!text.contains("--append-system-prompt") && !text.contains("disallowedTools"));
    assert!(saved[0].get("extraArgs").is_none());
}

/// Amendment 2026-12-13: a conductor saved as `default` loads as `auto`; a child
/// keeps the mode it was created with.
#[test]
fn a_saved_orchestrator_loads_in_auto_and_its_child_is_untouched() {
    let mut o = base("orch");
    o["permissionMode"] = json!("default");
    o["orchestrator"] = json!({"scope": ["p1"]});
    let mut c = base("c1");
    c["permissionMode"] = json!("acceptEdits");
    c["parentId"] = json!("orch");
    let engine = load(vec![o, c]);
    let mode = |id: &str| {
        engine
            .with_session(id, |s| s.permission_mode.clone())
            .unwrap()
    };
    assert_eq!(mode("orch"), "auto");
    assert_eq!(mode("c1"), "acceptEdits");
}
