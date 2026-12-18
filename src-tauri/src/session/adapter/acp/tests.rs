//! The ACP runtime against REAL captured traffic: turns, asks, stop and
//! resume, each replayed from `specs/research/fixtures/acp/` by the fake
//! agent of `testutil.rs`.
use super::protocol::METHOD_NOT_FOUND;
use super::testutil::*;

// ---------- the turn ----------

#[test]
fn a_turn_streams_text_and_tools_asks_for_the_edit_and_sends_allow_once_back() {
    // Run p3: fs/terminal NOT advertised — Grok reads, edits and runs itself.
    let t = turn(CLIENT_IO_OFF, "p3", context(None));
    let events = t.seen.wait("the approval card", |e| has(e, "permission"));
    assert_eq!(
        label(
            events
                .iter()
                .find(|e| label(e).starts_with("permission"))
                .unwrap()
        ),
        "permission Edit"
    );
    assert_eq!(t.control.pending_counts().permissions, 1);
    let block = block_of(&events, "permission");

    assert_eq!(
        t.control
            .decide_permission(&block, PermissionDecision::Allow),
        ControlAck::Applied
    );
    let events = t.seen.finished();
    let request = t.wire.calls("session/request_permission");
    assert!(
        request.is_empty(),
        "the client never sends a permission request"
    );
    assert_eq!(
        t.wire.reply_to(&json!(0)).unwrap()["result"],
        json!({"outcome": {"outcome": "selected", "optionId": "allow-once"}})
    );

    let labels = labels(&events);
    assert_eq!(
        labels[..3],
        ["capabilities", "anchor <SESSION_ID_P1>", "delivered"]
    );
    assert!(has(&events, "append"), "{labels:?}");
    assert!(has(&events, "think"), "{labels:?}");
    assert!(labels.contains(&"tool Edit".to_string()), "{labels:?}");
    assert!(
        labels.contains(&"done done true".to_string()),
        "the approved edit settles and refreshes the diff: {labels:?}"
    );
    assert!(labels.contains(&"tool Bash".to_string()), "{labels:?}");
    assert!(has(&events, "touched"));
    assert_eq!(labels.last().unwrap(), "finished");
    assert!(
        labels[labels.len() - 2].starts_with("usage Some(16061) "),
        "{labels:?}"
    );
    // The handshake asked for no client fs and no terminal.
    let init = &t.wire.calls("initialize")[0];
    assert_eq!(
        init["params"]["clientCapabilities"],
        json!({"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false})
    );
    assert_eq!(
        t.wire.calls("authenticate")[0]["params"],
        json!({"methodId": "grok.com"})
    );
    drop(t.runtime);
}

#[test]
fn a_denied_permission_sends_reject_once_and_ends_the_turn_cleanly() {
    // Spike run t2: Grok ends the turn `cancelled` after a reject, unasked.
    let t = turn(TURN, "t2", context(None));
    let events = t.seen.wait("the approval card", |e| has(e, "permission"));
    let block = block_of(&events, "permission");
    assert_eq!(
        t.control
            .decide_permission(&block, PermissionDecision::Deny),
        ControlAck::Applied
    );
    let events = t.seen.finished();
    let reply = t
        .wire
        .written()
        .into_iter()
        .find(|m| m["result"]["outcome"]["optionId"].is_string())
        .unwrap();
    assert_eq!(
        reply["result"],
        json!({"outcome": {"outcome": "selected", "optionId": "reject-once"}})
    );
    assert_eq!(
        label(events.last().unwrap()),
        "finished",
        "{:?}",
        labels(&events)
    );
    assert!(t.wire.calls("session/cancel").is_empty());
}

#[test]
fn client_capabilities_the_agent_asks_for_anyway_are_refused_method_not_found() {
    // t2 was captured with a client terminal: the agent still calls it.
    let t = turn(TURN, "t2", context(None));
    let events = t.seen.wait("the approval card", |e| has(e, "permission"));
    t.control
        .decide_permission(&block_of(&events, "permission"), PermissionDecision::Deny);
    t.seen.finished();
    let refused: Vec<Value> = t
        .wire
        .written()
        .into_iter()
        .filter(|m| m["error"]["code"] == json!(METHOD_NOT_FOUND))
        .collect();
    assert!(
        !refused.is_empty(),
        "terminal/* and fs/* are refused, never executed"
    );
}

#[test]
fn stop_sends_session_cancel_and_the_cancelled_turn_finishes() {
    let t = turn(TURN, "t5", context(None));
    t.seen.wait("streamed text", |e| has(e, "append"));
    t.control.interrupt();
    let events = t.seen.finished();
    assert_eq!(
        t.wire.calls("session/cancel")[0]["params"]["sessionId"],
        json!("<SESSION_ID_5>")
    );
    let labels = labels(&events);
    assert!(
        labels.iter().any(|l| l.starts_with("final ")),
        "the streamed text is closed: {labels:?}"
    );
    assert_eq!(labels.last().unwrap(), "finished");
    assert!(
        labels.iter().any(|l| l == "usage Some(1823) None"),
        "{labels:?}"
    );
}

#[test]
fn a_question_becomes_a_card_and_the_answer_goes_back_accepted() {
    let t = turn(QUESTIONS, "q1", context(None));
    let mut answered = 0;
    let mut replies = Vec::new();
    loop {
        let events = t.seen.wait("a question or the end", |e| {
            e.iter()
                .filter(|e| label(e).starts_with("question"))
                .count()
                > answered
                || e.iter().any(is_end)
        });
        let asked: Vec<String> = events
            .iter()
            .filter_map(|e| match e {
                RuntimeEvent::QuestionAsked { block_id, .. } => Some(block_id.clone()),
                _ => None,
            })
            .collect();
        if asked.len() == answered {
            break;
        }
        let block = asked[answered].clone();
        assert_eq!(t.control.pending_counts().questions, 1);
        assert_eq!(
            t.control
                .answer_question(&block, &json!({"Not asked?": "x"})),
            ControlAck::InvalidAnswer
        );
        assert_eq!(
            t.control
                .answer_question(&block, &json!({"Do you prefer red or blue?": "Red"})),
            ControlAck::Applied
        );
        answered += 1;
        replies.push(block);
    }
    let events = t.seen.finished();
    assert!(answered >= 1);
    let reply = t.wire.reply_to(&json!(0)).unwrap();
    assert_eq!(
        reply["result"],
        json!({"outcome": "accepted", "answers": {"Do you prefer red or blue?": "Red"}})
    );
    // The question's own tool card is hidden: only the question card shows.
    assert!(
        !labels(&events)
            .iter()
            .any(|l| l.contains("ask_user_question")),
        "{:?}",
        labels(&events)
    );
    assert_eq!(label(events.last().unwrap()), "finished");
}

#[test]
fn stopping_with_a_question_open_answers_it_cancelled() {
    let t = turn(QUESTIONS, "q1", context(None));
    t.seen.wait("a question", |e| has(e, "question"));
    t.control.interrupt();
    assert_eq!(
        t.wire.await_reply(&json!(0))["result"],
        json!({"outcome": "cancelled"})
    );
    assert_eq!(t.control.pending_counts().questions, 0);
    assert_eq!(t.wire.await_calls("session/cancel").len(), 1);
}

// ---------- resume ----------

#[test]
fn a_saved_anchor_is_resumed_without_a_new_session() {
    let t = turn(CLIENT_IO_OFF, "p3", context(Some("<SESSION_ID_P1>")));
    let events = t.seen.wait("the approval card", |e| has(e, "permission"));
    assert_eq!(
        t.wire.calls("session/resume")[0]["params"]["sessionId"],
        json!("<SESSION_ID_P1>")
    );
    assert!(t.wire.calls("session/new").is_empty());
    assert!(!has(&events, "anchor"), "the anchor is unchanged");
    t.control
        .decide_permission(&block_of(&events, "permission"), PermissionDecision::Allow);
    t.seen.finished();
}

#[test]
fn an_anchor_the_agent_cannot_reopen_starts_fresh_and_says_so() {
    // A session saved by the headless transport carries Francois' own id.
    let wire = Arc::new(Wire::default());
    wire.resume_fails.store(true, Ordering::SeqCst);
    let runtime = AcpRuntime::with_launcher(
        &PROFILE,
        launcher(script(CLIENT_IO_OFF, "p3"), wire.clone()),
    );
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(context(Some("s1")), Arc::new(Sink(seen.clone())))
        .unwrap();
    let events = seen.wait("the approval card", |e| has(e, "permission"));
    let labels = labels(&events);
    assert_eq!(
        labels[..4],
        [
            "capabilities",
            "resume-degraded",
            "anchor <SESSION_ID_P1>",
            "delivered"
        ]
    );
    control.decide_permission(&block_of(&events, "permission"), PermissionDecision::Allow);
    seen.finished();
}

#[test]
fn the_child_is_kept_across_turns_and_respawned_when_its_settings_change() {
    let wire = Arc::new(Wire::default());
    let runtime = AcpRuntime::with_launcher(
        &PROFILE,
        launcher(script(CLIENT_IO_OFF, "p3"), wire.clone()),
    );
    let run = |ctx: TurnContext| {
        let seen = Arc::new(Seen::default());
        let control = runtime
            .begin_turn(ctx, Arc::new(Sink(seen.clone())))
            .unwrap();
        let events = seen.wait("the approval card", |e| has(e, "permission"));
        control.decide_permission(&block_of(&events, "permission"), PermissionDecision::Allow);
        seen.finished()
    };
    let mut second = context(Some("<SESSION_ID_P1>"));
    second.scope.generation = 2;
    run(context(None));
    run(second.clone());
    assert_eq!(
        wire.launches.load(Ordering::SeqCst),
        1,
        "same settings, same child"
    );
    assert!(
        wire.calls("session/resume").is_empty(),
        "the live session is reused as is"
    );

    let mut third = second;
    third.scope.generation = 3;
    third.model_id = "grok-4.7".into();
    run(third);
    assert_eq!(
        wire.launches.load(Ordering::SeqCst),
        2,
        "a model change respawns"
    );
    assert_eq!(
        wire.calls("session/resume").len(),
        1,
        "and resumes the session on the new child"
    );
}

#[test]
fn plan_mode_is_set_on_the_session_and_accept_edits_answers_edits_itself() {
    let mut ctx = context(None);
    ctx.permission_mode = "acceptEdits".into();
    let t = turn(CLIENT_IO_OFF, "p3", ctx);
    let events = t.seen.finished();
    assert!(
        !has(&events, "permission"),
        "no card: the mode allowed the edit"
    );
    assert_eq!(
        t.wire.reply_to(&json!(0)).unwrap()["result"]["outcome"]["optionId"],
        json!("allow-once")
    );

    let mut ctx = context(None);
    ctx.permission_mode = "plan".into();
    let t = turn(CLIENT_IO_OFF, "p3", ctx);
    t.seen.wait("the approval card", |e| has(e, "permission"));
    assert_eq!(
        t.wire.calls("session/set_mode")[0]["params"]["modeId"],
        json!("plan")
    );
}

#[test]
fn a_turn_while_one_runs_is_busy_and_compaction_is_refused() {
    let t = turn(CLIENT_IO_OFF, "p3", context(None));
    let mut again = context(None);
    again.scope.generation = 2;
    let busy = t
        .runtime
        .begin_turn(again, Arc::new(Sink(Arc::new(Seen::default()))))
        .err()
        .unwrap();
    assert_eq!(busy.code, ErrorCode::SessionBusy);
    let mut compact = context(None);
    compact.mode = TurnMode::Compact;
    assert_eq!(
        t.runtime.preflight(&compact).unwrap_err().code,
        ErrorCode::RuntimeUnsupported
    );
    let events = t.seen.wait("the approval card", |e| has(e, "permission"));
    t.control
        .decide_permission(&block_of(&events, "permission"), PermissionDecision::Allow);
    t.seen.finished();
}

#[test]
fn a_child_that_dies_mid_turn_closes_the_connection() {
    let wire = Arc::new(Wire::default());
    let dead: Launcher = {
        let wire = wire.clone();
        Arc::new(move |_launch, receive| {
            wire.launches.fetch_add(1, Ordering::SeqCst);
            let (writer, from_client, frames, to_client) = pipe();
            std::thread::spawn(move || {
                // Answer the handshake, then die on the prompt.
                while let Ok(m) = from_client.recv() {
                    let id = m["id"].clone();
                    match m["method"].as_str() {
                        Some("initialize") => {
                            let _ = to_client.send(Some(json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":1,"agentCapabilities":{}}}).to_string()));
                        }
                        Some("session/new") => {
                            let _ = to_client.send(Some(
                                json!({"jsonrpc":"2.0","id":id,"result":{"sessionId":"S"}})
                                    .to_string(),
                            ));
                        }
                        Some("session/prompt") => {
                            let _ = to_client.send(None);
                            break;
                        }
                        _ => {}
                    }
                }
            });
            Ok(Transport::start(None, writer, frames, "Grok", receive))
        })
    };
    let runtime = AcpRuntime::with_launcher(&PROFILE, dead);
    let seen = Arc::new(Seen::default());
    runtime
        .begin_turn(context(None), Arc::new(Sink(seen.clone())))
        .unwrap();
    let events = seen.finished();
    // `Closed` reaches the runtime before the prompt's waiter is released:
    // always one `ConnectionClosed`, which also releases the session binding.
    let end = label(events.last().unwrap());
    assert!(end.starts_with("closed "), "{end}");
    assert_eq!(events.iter().filter(|e| is_end(e)).count(), 1);
    assert!(!has(&events, "finished"));
}
