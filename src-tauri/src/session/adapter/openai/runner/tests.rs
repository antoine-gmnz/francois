use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering as TestOrdering};

// ---------- resolved_path_for / path_arg_of (FR-13) ----------
//
// round_trip_cap_hit / context_exceeded / tool_call_error /
// thread_tool_call / build_request_messages moved to blocks.rs along
// with the tests that cover them.

fn temp_cwd(label: &str) -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, TestOrdering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "francois-oai-runner-{label}-{}-{n}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn resolved_path_for_bash_is_always_none() {
    assert_eq!(
        resolved_path_for(FrancoisTool::Bash, &json!({ "command": "ls" }), "/repo"),
        None
    );
}

#[test]
fn resolved_path_for_a_path_tool_resolves_inside_cwd() {
    let cwd = temp_cwd("resolve");
    std::fs::write(cwd.join("a.ts"), b"x").unwrap();
    let cwd_str = cwd.to_string_lossy().to_string();
    let resolved = resolved_path_for(
        FrancoisTool::Read,
        &json!({ "file_path": cwd.join("a.ts").to_string_lossy() }),
        &cwd_str,
    )
    .expect("resolves inside cwd");
    assert!(resolved.starts_with(std::fs::canonicalize(&cwd).unwrap()));
    std::fs::remove_dir_all(&cwd).ok();
}

#[test]
fn resolved_path_for_returns_none_without_a_path_argument() {
    let cwd = temp_cwd("no-path-arg");
    let cwd_str = cwd.to_string_lossy().to_string();
    assert_eq!(
        resolved_path_for(FrancoisTool::Read, &json!({}), &cwd_str),
        None
    );
    std::fs::remove_dir_all(&cwd).ok();
}

#[test]
fn path_arg_of_defaults_grep_and_glob_to_cwd_when_omitted() {
    let cwd = "/repo/session-cwd";
    for tool in [FrancoisTool::Grep, FrancoisTool::Glob] {
        assert_eq!(
            path_arg_of(tool, &json!({}), cwd),
            Some(cwd),
            "{tool} with an omitted path must default to cwd"
        );
    }
    // Read still gets no default — file_path is required for it.
    assert_eq!(path_arg_of(FrancoisTool::Read, &json!({}), cwd), None);
}

#[test]
fn resolved_path_for_grep_and_glob_with_no_path_argument_resolves_to_cwd() {
    // Before the fix this came back `None` for both tools, and
    // `tools::execute` fell through to its own internal-error string
    // instead of running the call.
    let cwd = temp_cwd("resolve-default");
    let cwd_str = cwd.to_string_lossy().to_string();
    for tool in [FrancoisTool::Grep, FrancoisTool::Glob] {
        let resolved = resolved_path_for(tool, &json!({}), &cwd_str)
            .unwrap_or_else(|| panic!("{tool} with no path argument must resolve to cwd"));
        assert!(resolved.starts_with(std::fs::canonicalize(&cwd).unwrap()));
    }
    std::fs::remove_dir_all(&cwd).ok();
}

// ---------- the park publishes through the sink (MP-1) ----------

struct Recorder {
    events: Mutex<Vec<RuntimeEvent>>,
    outcome: crate::session::application::ApplyOutcome,
    /// Looks at each event as the sink receives it.
    on_publish: Box<dyn Fn(&RuntimeEvent) + Send + Sync>,
}
impl RuntimeEventSink for Recorder {
    fn publish(
        &self,
        envelope: crate::session::application::RuntimeEventEnvelope,
    ) -> Result<crate::session::application::ApplyOutcome, AppError> {
        (self.on_publish)(&envelope.event);
        self.events.lock().unwrap().push(envelope.event);
        Ok(self.outcome)
    }
}
fn recorder(
    outcome: crate::session::application::ApplyOutcome,
    on_publish: impl Fn(&RuntimeEvent) + Send + Sync + 'static,
) -> Arc<Recorder> {
    Arc::new(Recorder {
        events: Mutex::new(Vec::new()),
        outcome,
        on_publish: Box::new(on_publish),
    })
}
fn handle() -> Arc<FrancoisTurnHandle> {
    Arc::new(FrancoisTurnHandle {
        interrupted: Arc::new(AtomicBool::new(false)),
        pending: Arc::new(Mutex::new(HashMap::new())),
    })
}
fn sequenced(sink: Arc<Recorder>) -> SequencedSink {
    SequencedSink::new(RuntimeScope::default(), sink)
}
use crate::session::application::{ApplyOutcome, RuntimeScope};

#[test]
fn a_decision_wakes_the_park_and_the_ask_was_claimable_when_it_was_published() {
    let handle = handle();
    let seen_pending = Arc::new(Mutex::new(None));
    let sink = {
        let (handle, seen) = (handle.clone(), seen_pending.clone());
        recorder(ApplyOutcome::Applied, move |event| {
            if let RuntimeEvent::PermissionAsked { block_id, .. } = event {
                // The card is visible: a decision may arrive right now, so
                // the ask must already be parked and claimable.
                *seen.lock().unwrap() = Some(handle.pending_permission_pattern(block_id));
                assert_eq!(
                    handle.decide_permission(block_id, PermissionDecision::Allow),
                    ControlAck::Applied
                );
            }
        })
    };
    let out = sequenced(sink.clone());
    let decision = handle.park(
        &out,
        "/repo",
        FrancoisTool::Bash,
        &json!({ "command": "ls" }),
    );
    assert!(matches!(decision, Some(PermissionDecision::Allow)));
    let pattern = seen_pending.lock().unwrap().clone().unwrap();
    assert!(pattern.is_some(), "parked before it was published");
    let events = sink.events.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert!(matches!(events[0], RuntimeEvent::PermissionAsked { .. }));
    assert_eq!(
        handle.pending_counts().permissions,
        0,
        "claimed exactly once"
    );
}

#[test]
fn a_sink_that_refuses_the_card_abandons_the_park_without_executing_anything() {
    for outcome in [ApplyOutcome::Stale, ApplyOutcome::Closed] {
        let handle = handle();
        let out = sequenced(recorder(outcome, |_| {}));
        let decision = handle.park(
            &out,
            "/repo",
            FrancoisTool::Bash,
            &json!({ "command": "ls" }),
        );
        assert!(decision.is_none(), "{outcome:?} must not park");
        assert_eq!(handle.pending_counts().permissions, 0);
    }
}

#[test]
fn an_interrupt_unwinds_the_park_and_drops_the_unclaimed_ask() {
    let handle = handle();
    let sink = {
        let handle = handle.clone();
        recorder(ApplyOutcome::Applied, move |event| {
            if matches!(event, RuntimeEvent::PermissionAsked { .. }) {
                handle.interrupt();
            }
        })
    };
    let out = sequenced(sink);
    let decision = handle.park(
        &out,
        "/repo",
        FrancoisTool::Bash,
        &json!({ "command": "ls" }),
    );
    assert!(decision.is_none());
    assert_eq!(handle.pending_counts().permissions, 0);
}

// ---------- the park through the real owner, reducer and projection ----------

use crate::session::application::{
    self, apply_event, install_control, RuntimeEffectPort, RuntimeEventEnvelope, RuntimeOwner,
    SessionStatePort,
};
use crate::session::runtime_bridge::{EngineState, Rules};
use crate::session::testenv::TestEnv;
use crate::session::testutil::{test_engine_with, test_session};

struct Projection(Arc<TestEnv>);
impl RuntimeEffectPort for Projection {
    fn apply(&self, _: &RuntimeScope, event: RuntimeEvent) -> Result<(), AppError> {
        crate::session::runtime_bridge::project_runtime_event(&*self.0, "s1", "/repo", event)
    }
}
struct Direct {
    owner: Arc<RuntimeOwner>,
    env: Arc<TestEnv>,
}
impl RuntimeEventSink for Direct {
    fn publish(&self, envelope: RuntimeEventEnvelope) -> Result<ApplyOutcome, AppError> {
        apply_event(&self.owner, &Projection(self.env.clone()), envelope)
    }
}

/// A running session whose turn is claimed and whose control is installed,
/// as `application::start` leaves it before the loop thread publishes.
fn running_turn() -> (Arc<TestEnv>, Arc<FrancoisTurnHandle>, Arc<SequencedSink>) {
    let mut session = test_session();
    session.status = "running".into();
    let env = Arc::new(TestEnv {
        engine: test_engine_with(session),
        ..Default::default()
    });
    let ctx = crate::session::turn::build_turn_context(
        &env.engine,
        "s1",
        "t".into(),
        "hi".into(),
        TurnMode::Normal,
    )
    .unwrap();
    let state = EngineState(&env.engine);
    let (ctx, owner) = state.claim_start(ctx).unwrap();
    let handle = handle();
    assert!(install_control(&owner, handle.clone()));
    assert!(state.install(&ctx.scope, handle.clone()));
    let sink = Arc::new(Direct {
        owner,
        env: env.clone(),
    });
    (env, handle, Arc::new(SequencedSink::new(ctx.scope, sink)))
}
fn kinds(env: &TestEnv) -> Vec<String> {
    env.session_events
        .lock()
        .unwrap()
        .iter()
        .map(|e| {
            let v = serde_json::to_value(e).unwrap();
            match v["state"].as_str().or(v["status"].as_str()) {
                Some(detail) => format!("{}:{detail}", v["type"].as_str().unwrap()),
                None => v["type"].as_str().unwrap().to_string(),
            }
        })
        .collect()
}
fn asked_block(env: &TestEnv) -> String {
    loop {
        let found = env
            .session_events
            .lock()
            .unwrap()
            .iter()
            .find_map(|e| match e {
                crate::session::SessionEvent::PermissionAsked { block_id, .. } => {
                    Some(block_id.clone())
                }
                _ => None,
            });
        if let Some(id) = found {
            return id;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_decision_resolves_the_parked_card_exactly_once_and_unparks_the_status() {
    let (env, handle, out) = running_turn();
    let parked = {
        let (handle, out) = (handle.clone(), out.clone());
        std::thread::spawn(move || {
            handle.park(
                &out,
                "/repo",
                FrancoisTool::Bash,
                &json!({ "command": "ls" }),
            )
        })
    };
    let block_id = asked_block(&env);
    application::decide_permission(
        &EngineState(&env.engine),
        &Projection(env.clone()),
        &Rules(&env.engine),
        "s1",
        &block_id,
        PermissionDecision::Allow,
        false,
        None,
    )
    .unwrap();
    assert!(matches!(
        parked.join().unwrap(),
        Some(PermissionDecision::Allow)
    ));
    // The loop then settles the turn: nothing is left to resolve a second time.
    assert!(out.send(RuntimeEvent::TurnFinished));
    assert_eq!(
        kinds(&env),
        [
            "permission.asked",
            "session.status:awaiting_approval",
            "permission.resolved:allowed",
            "session.status:running",
        ]
    );
}

#[test]
fn an_interrupt_while_parked_cancels_the_card_once_and_settles_the_turn() {
    let (env, handle, out) = running_turn();
    let parked = {
        let (handle, out) = (handle.clone(), out.clone());
        std::thread::spawn(move || {
            handle.park(
                &out,
                "/repo",
                FrancoisTool::Bash,
                &json!({ "command": "ls" }),
            )
        })
    };
    asked_block(&env);
    application::interrupt(&EngineState(&env.engine), "s1").unwrap();
    assert!(parked.join().unwrap().is_none());
    // What the loop does next: the cancelled tool step, then the turn ends.
    assert!(out.send(normalize::tool_completed("t1", "Bash", "cancelled", None)));
    assert!(out.send(RuntimeEvent::TurnFinished));
    let kinds = kinds(&env);
    assert_eq!(
        kinds
            .iter()
            .filter(|k| k.starts_with("permission.resolved"))
            .count(),
        1,
        "{kinds:?}"
    );
    assert!(
        kinds.contains(&"permission.resolved:cancelled".to_string()),
        "{kinds:?}"
    );
    assert!(!out.send(RuntimeEvent::TurnFinished), "the turn is closed");
}
