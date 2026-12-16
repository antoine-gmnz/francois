//! The ACP runtime's lifecycle: through the application layer (the stand-in
//! for "the approval reaches Grok"), a live run against the real CLI, and the
//! stop/close paths a hand-written agent drives.
use super::testutil::*;

#[test]
fn permissions_decide_reaches_grok_and_the_card_resolves_allowed() {
    let wire = Arc::new(Wire::default());
    let runtime = AcpRuntime::with_launcher(
        &PROFILE,
        launcher(script(CLIENT_IO_OFF, "p3"), wire.clone()),
    );
    let seen = Arc::new(Seen::default());
    let effects = Arc::new(Effects(seen.clone()));
    let state = State {
        owner: Mutex::new(None),
    };
    start(&state, &runtime, effects.clone(), context(None)).unwrap();
    let events = seen.wait("the approval card", |e| has(e, "permission"));
    let block = block_of(&events, "permission");

    // `remember` is refused for Grok before anything reaches the agent.
    let refused = decide_permission(
        &state,
        effects.as_ref(),
        &NoRules,
        "s1",
        &block,
        PermissionDecision::Allow,
        true,
        None,
    );
    assert_eq!(refused.unwrap_err().code, ErrorCode::RuntimeUnsupported);
    assert!(wire.reply_to(&json!(0)).is_none());

    decide_permission(
        &state,
        effects.as_ref(),
        &NoRules,
        "s1",
        &block,
        PermissionDecision::Allow,
        false,
        None,
    )
    .unwrap();
    let events = seen.finished();
    assert!(events.iter().any(
        |e| matches!(e, RuntimeEvent::PermissionDecided { outcome, .. } if outcome == "allowed")
    ));
    assert_eq!(
        wire.reply_to(&json!(0)).unwrap()["result"],
        json!({"outcome": {"outcome": "selected", "optionId": "allow-once"}})
    );
    // A second decision on the same card never reaches the agent twice.
    assert!(decide_permission(
        &state,
        effects.as_ref(),
        &NoRules,
        "s1",
        &block,
        PermissionDecision::Deny,
        false,
        None
    )
    .is_err());
}

#[test]
fn session_answer_question_reaches_grok_and_the_card_resolves_answered() {
    let wire = Arc::new(Wire::default());
    let runtime =
        AcpRuntime::with_launcher(&PROFILE, launcher(script(QUESTIONS, "q1"), wire.clone()));
    let seen = Arc::new(Seen::default());
    let effects = Arc::new(Effects(seen.clone()));
    let state = State {
        owner: Mutex::new(None),
    };
    start(&state, &runtime, effects.clone(), context(None)).unwrap();
    let events = seen.wait("the question card", |e| has(e, "question"));
    let block = block_of(&events, "question");
    answer_question(
        &state,
        effects.as_ref(),
        "s1",
        &block,
        &json!({"Do you prefer red or blue?": "Red"}),
    )
    .unwrap();
    let events = seen.wait("the answer", |e| {
        e.iter()
            .any(|e| matches!(e, RuntimeEvent::QuestionAnswered { .. }))
    });
    assert!(!events.is_empty());
    assert_eq!(
        wire.await_reply(&json!(0))["result"],
        json!({"outcome": "accepted", "answers": {"Do you prefer red or blue?": "Red"}})
    );
    // Close the session: every still-open ask is answered `cancelled`.
    close(&state, effects.as_ref(), "s1").unwrap();
}

// ---------- live (manual) ----------

/// The real `grok agent stdio`, through the production launcher and Grok's
/// real profile: an edit asks, the approval goes back, the file changes.
/// Costs one prompt, so it is ignored by default:
/// `FRANCOIS_LIVE_GROK_HOME=<signed-in GROK_HOME> cargo test live_grok -- --ignored`
/// (`grok` must resolve on PATH).
#[test]
#[ignore]
fn live_grok_turn_asks_and_the_approval_reaches_the_cli() {
    let Ok(home) = std::env::var("FRANCOIS_LIVE_GROK_HOME") else {
        return;
    };
    let profile =
        match crate::session::adapter::descriptor::descriptor(AgentRuntime::Grok).transport {
            crate::session::adapter::descriptor::Transport::Acp(profile) => profile,
            _ => panic!("grok runs on ACP"),
        };
    let dir = std::env::temp_dir().join(format!("francois-acp-live-{}", crate::ids::uuid()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("notes.txt"), "alpha\nbeta\n").unwrap();
    let mut ctx = context(None);
    ctx.cwd = dir.to_string_lossy().into_owned();
    ctx.model_id = std::env::var("FRANCOIS_LIVE_GROK_MODEL").unwrap_or_else(|_| "grok-4.6".into());
    ctx.text = "In this folder, change the line \"beta\" in notes.txt to \"BETA\". Use no other tool than the edit. Then reply with one word: done.".into();
    ctx.execution.environment = vec![("GROK_HOME".into(), home)];
    let runtime = AcpRuntime::new(profile);
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(ctx, Arc::new(Sink(seen.clone())))
        .unwrap();
    let events = seen.wait("the approval card", |e| {
        has(e, "permission") || e.iter().any(is_end)
    });
    eprintln!("{:?}", labels(&events));
    let block = block_of(&events, "permission");
    assert_eq!(
        control.decide_permission(&block, PermissionDecision::Allow),
        ControlAck::Applied
    );
    let events = seen.finished();
    eprintln!("{:?}", labels(&events));
    assert_eq!(label(events.last().unwrap()), "finished");
    assert_eq!(
        std::fs::read_to_string(dir.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "alpha\nBETA\n"
    );
    runtime.close();
}

#[test]
fn a_stop_that_races_the_prompt_is_sent_again_once_the_prompt_is_in_flight() {
    // `set_mode` is held until the test has pressed Stop; the agent then only
    // ends its prompt on a `session/cancel` that arrives AFTER the prompt.
    let (held_tx, held_rx) = mpsc::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let held_tx = Mutex::new(held_tx);
    let release_rx = Mutex::new(release_rx);
    let prompt = Mutex::new(None::<Value>);
    let (launcher, written) = fake(move |m, to| {
        if handshake(m, to) {
            return;
        }
        match m["method"].as_str() {
            Some("session/set_mode") => {
                held_tx.lock().unwrap().send(()).unwrap();
                release_rx.lock().unwrap().recv().unwrap();
                answer(to, &m["id"], json!({}));
            }
            Some("session/prompt") => *prompt.lock().unwrap() = Some(m["id"].clone()),
            Some("session/cancel") => {
                if let Some(id) = prompt.lock().unwrap().take() {
                    answer(to, &id, json!({"stopReason": "cancelled"}));
                }
            }
            _ => {}
        }
    });
    let runtime = AcpRuntime::with_launcher(&PROFILE, launcher);
    let seen = Arc::new(Seen::default());
    let mut ctx = context(None);
    ctx.permission_mode = "plan".into();
    let control = runtime
        .begin_turn(ctx, Arc::new(Sink(seen.clone())))
        .unwrap();
    held_rx.recv_timeout(Duration::from_secs(20)).unwrap();
    control.interrupt();
    release_tx.send(()).unwrap();
    let events = seen.finished();
    assert_eq!(label(events.last().unwrap()), "finished");
    let methods: Vec<String> = written
        .lock()
        .unwrap()
        .iter()
        .filter_map(|m| m["method"].as_str().map(str::to_string))
        .collect();
    let prompt_at = methods.iter().position(|m| m == "session/prompt").unwrap();
    assert!(
        methods[prompt_at..].iter().any(|m| m == "session/cancel"),
        "{methods:?}"
    );
}

#[test]
fn an_agent_that_ignores_cancel_is_closed_after_the_grace_and_the_turn_ends() {
    let (launcher, _) = fake(|m, to| {
        handshake(m, to);
    });
    let runtime = AcpRuntime::with_stop_grace(&PROFILE, launcher, Duration::from_millis(50));
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(context(None), Arc::new(Sink(seen.clone())))
        .unwrap();
    seen.wait("the prompt", |e| has(e, "delivered"));
    std::thread::sleep(Duration::from_millis(50));
    control.interrupt();
    assert_eq!(label(seen.finished().last().unwrap()), "finished");
    // The session is not left busy: the next turn starts on a fresh child.
    let mut next = context(Some("S"));
    next.scope.generation = 2;
    assert!(runtime
        .begin_turn(next, Arc::new(Sink(Arc::new(Seen::default()))))
        .is_ok());
}

/// A sink whose owner went away once the approval card was published.
struct ClosingAtAsk(Arc<Seen>);
impl RuntimeEventSink for ClosingAtAsk {
    fn publish(&self, envelope: RuntimeEventEnvelope) -> Result<ApplyOutcome, AppError> {
        let ask = matches!(envelope.event, RuntimeEvent::PermissionAsked { .. });
        self.0.push(envelope.event);
        Ok(if ask {
            ApplyOutcome::Closed
        } else {
            ApplyOutcome::Applied
        })
    }
}

#[test]
fn when_the_application_stops_taking_events_the_agent_turn_is_stopped_too() {
    let wire = Arc::new(Wire::default());
    let runtime = AcpRuntime::with_launcher(
        &PROFILE,
        launcher(script(CLIENT_IO_OFF, "p3"), wire.clone()),
    );
    let seen = Arc::new(Seen::default());
    runtime
        .begin_turn(context(None), Arc::new(ClosingAtAsk(seen.clone())))
        .unwrap();
    // Nobody can answer the card any more: the agent is told `cancelled`
    // and its turn is cancelled.
    assert_eq!(
        wire.await_reply(&json!(0))["result"],
        json!({"outcome": {"outcome": "cancelled"}})
    );
    assert_eq!(wire.await_calls("session/cancel").len(), 1);
}

// ---------- a session saved by the headless transport ----------

/// The real projection, the way `AppEffects` runs it.
struct Projected(Arc<crate::session::testenv::TestEnv>, Arc<Seen>);
impl RuntimeEventSink for Projected {
    fn publish(&self, envelope: RuntimeEventEnvelope) -> Result<ApplyOutcome, AppError> {
        self.1.push(envelope.event.clone());
        crate::session::runtime_bridge::project_runtime_event(
            self.0.as_ref(),
            "s1",
            "/repo",
            envelope.event,
        )?;
        Ok(ApplyOutcome::Applied)
    }
}

#[test]
fn a_session_saved_by_the_headless_transport_reanchors_on_a_fresh_grok_session() {
    // Before MP-5 a Grok session's anchor was Francois' own session id. Grok
    // answers `session/resume` on an id it does not know with this error
    // (captured live from grok 1.0.106, no prompt spent) and stays usable.
    let mut session = crate::session::testutil::test_session();
    session.agent_runtime = AgentRuntime::Grok;
    session.claude_session_id = Some("s1".into());
    let env = Arc::new(crate::session::testenv::TestEnv {
        engine: crate::session::testutil::test_engine_with(session),
        ..Default::default()
    });
    let wire = Arc::new(Wire::default());
    *wire.resume_error.lock().unwrap() = Some(json!({"code": -32603, "message": "Path not found.",
        "data": {"detail": "The system cannot find the path specified. (os error 3)", "code": "FS_NOT_FOUND"}}));
    let runtime = AcpRuntime::with_launcher(
        &PROFILE,
        launcher(script(CLIENT_IO_OFF, "p3"), wire.clone()),
    );
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(
            context(Some("s1")),
            Arc::new(Projected(env.clone(), seen.clone())),
        )
        .unwrap();
    let events = seen.wait("the approval card", |e| has(e, "permission"));
    assert_eq!(
        labels(&events)[..3],
        ["capabilities", "resume-degraded", "anchor <SESSION_ID_P1>"]
    );
    // The user is told, and the session's anchor is now Grok's own session —
    // the next turn resumes it instead of degrading again.
    assert!(env
        .session_events
        .lock()
        .unwrap()
        .iter()
        .any(|e| matches!(e, crate::session::SessionEvent::ResumeFailed { .. })));
    assert_eq!(
        env.engine
            .with_session("s1", |s| s.claude_session_id.clone())
            .flatten()
            .as_deref(),
        Some("<SESSION_ID_P1>")
    );
    control.decide_permission(&block_of(&events, "permission"), PermissionDecision::Allow);
    seen.finished();
}
