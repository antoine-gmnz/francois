//! The ACP runtime against REAL captured traffic (`specs/research/fixtures/
//! acp/`): a fake agent replays a captured run's agent→client lines, waits
//! where the captured client answered, and records everything this client
//! writes — so each test asserts both what Francois shows and what it sends
//! back to the agent.
use super::protocol::METHOD_NOT_FOUND;
use super::runtime::{AcpRuntime, Launcher};
use super::transport::{tests::pipe, Transport};
use super::{xai, AcpProfile, LaunchSettings};
use crate::ipc::{AppError, ErrorCode};
use crate::permissions::PermissionRule;
use crate::session::application::*;
use crate::session::{AgentRuntime, ResponseMode};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const TURN: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-authenticated-turn.ndjson");
const QUESTIONS: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-ask-user-question.ndjson");
const CLIENT_IO_OFF: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-client-io-off.ndjson");

fn no_args(_: &LaunchSettings) -> Vec<String> {
    Vec::new()
}

static PROFILE: AcpProfile = AcpProfile {
    runtime: AgentRuntime::Grok,
    agent: "Grok",
    cli: &crate::vendor_cli::GROK,
    args: no_args,
    auth_method: Some("grok.com"),
    plan_mode: Some("plan"),
    extensions: &xai::EXTENSIONS,
};

// ---------- the fake agent ----------

/// One captured run, from the client's `session/prompt` to the agent's
/// response to it.
struct Script {
    session: String,
    prompt_id: Value,
    lines: Vec<(String, Value)>,
}

fn script(fixture: &str, run: &str) -> Script {
    let mut lines = Vec::new();
    let mut prompt: Option<(String, Value)> = None;
    for line in fixture.lines().filter(|l| !l.trim().is_empty()) {
        let record: Value = serde_json::from_str(line).unwrap();
        if record["run"] != run {
            continue;
        }
        let dir = record["dir"].as_str().unwrap_or_default().to_string();
        let msg = record["msg"].clone();
        if dir == "c2a" && msg["method"] == "session/prompt" {
            prompt = Some((
                msg["params"]["sessionId"].as_str().unwrap().to_string(),
                msg["id"].clone(),
            ));
            continue;
        }
        let Some((_, prompt_id)) = &prompt else {
            continue;
        };
        if dir != "c2a" && dir != "a2c" {
            continue;
        }
        let ends = dir == "a2c" && msg.get("method").is_none() && msg["id"] == *prompt_id;
        lines.push((dir, msg));
        if ends {
            break;
        }
    }
    let (session, prompt_id) = prompt.unwrap_or_else(|| panic!("run {run} has a prompt"));
    Script {
        session,
        prompt_id,
        lines,
    }
}

#[derive(Default)]
struct Wire {
    /// Everything the client wrote, in order, across every launch.
    written: Mutex<Vec<Value>>,
    launches: AtomicUsize,
    resume_fails: std::sync::atomic::AtomicBool,
}

impl Wire {
    fn written(&self) -> Vec<Value> {
        self.written.lock().unwrap().clone()
    }
    /// The client's reply to the agent's request `id`.
    fn reply_to(&self, id: &Value) -> Option<Value> {
        self.written()
            .into_iter()
            .find(|m| m.get("method").is_none() && m["id"] == *id)
    }
    /// Like `reply_to`, for a reply the agent may not have read yet.
    fn await_reply(&self, id: &Value) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(reply) = self.reply_to(id) {
                return reply;
            }
            assert!(Instant::now() < deadline, "no reply to {id}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn await_calls(&self, method: &str) -> Vec<Value> {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let calls = self.calls(method);
            if !calls.is_empty() {
                return calls;
            }
            assert!(Instant::now() < deadline, "no {method}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn calls(&self, method: &str) -> Vec<Value> {
        self.written()
            .into_iter()
            .filter(|m| m["method"] == method)
            .collect()
    }
}

struct Agent {
    inbox: VecDeque<Value>,
    from_client: mpsc::Receiver<Value>,
    to_client: mpsc::Sender<Option<String>>,
    wire: Arc<Wire>,
}

impl Agent {
    fn next(&mut self) -> Option<Value> {
        if let Some(m) = self.inbox.pop_front() {
            return Some(m);
        }
        let m = self
            .from_client
            .recv_timeout(Duration::from_secs(20))
            .ok()?;
        self.wire.written.lock().unwrap().push(m.clone());
        Some(m)
    }
    /// Wait for the client message `matches` accepts; others queue up.
    fn wait_for(&mut self, matches: impl Fn(&Value) -> bool) -> Option<Value> {
        if let Some(i) = self.inbox.iter().position(&matches) {
            return self.inbox.remove(i);
        }
        loop {
            let m = self
                .from_client
                .recv_timeout(Duration::from_secs(20))
                .ok()?;
            self.wire.written.lock().unwrap().push(m.clone());
            if matches(&m) {
                return Some(m);
            }
            self.inbox.push_back(m);
        }
    }
    fn send(&self, value: &Value) {
        let _ = self.to_client.send(Some(value.to_string()));
    }
    fn respond(&self, id: &Value, result: Value) {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    fn serve(mut self, script: Arc<Script>) {
        while let Some(m) = self.next() {
            let Some(method) = m["method"].as_str() else {
                continue;
            };
            let id = m["id"].clone();
            match method {
                "initialize" => self.respond(&id, json!({"protocolVersion": 1,
                    "agentCapabilities": {"loadSession": true, "sessionCapabilities": {"resume": {}}},
                    "authMethods": [{"id": "grok.com", "name": "Grok"}]})),
                "authenticate" => self.respond(&id, json!({})),
                "session/new" => self.respond(&id, json!({"sessionId": script.session})),
                "session/resume" | "session/load" => {
                    if self.wire.resume_fails.load(Ordering::SeqCst) {
                        self.send(&json!({"jsonrpc":"2.0","id":id,"error":{"code":-32002,"message":"Resource not found"}}));
                    } else {
                        self.respond(&id, json!({}));
                    }
                }
                "session/set_mode" => self.respond(&id, json!({})),
                "session/prompt" => self.play(&script, &id),
                _ => {}
            }
        }
    }

    /// Replay the captured run. A captured client reply is a wait point: the
    /// replay goes on only once THIS client has replied to the same id (its
    /// reply may differ — that is what the tests assert).
    fn play(&mut self, script: &Script, prompt_id: &Value) {
        let mut asked: Vec<Value> = Vec::new();
        let mut owed: Vec<Value> = Vec::new();
        for (dir, msg) in &script.lines {
            if dir == "c2a" {
                if msg["method"] == "session/cancel" {
                    self.wait_for(|m| m["method"] == "session/cancel");
                } else if msg.get("method").is_none() {
                    let id = msg["id"].clone();
                    if asked.contains(&id) {
                        self.wait_for(|m| m.get("method").is_none() && m["id"] == id);
                    } else {
                        owed.push(id);
                    }
                }
                continue;
            }
            if msg.get("method").is_none() && msg["id"] == script.prompt_id {
                let mut response = msg.clone();
                response["id"] = prompt_id.clone();
                self.send(&response);
                return;
            }
            self.send(msg);
            if msg.get("method").is_some() && msg.get("id").is_some() {
                let id = msg["id"].clone();
                asked.push(id.clone());
                if let Some(i) = owed.iter().position(|o| *o == id) {
                    owed.remove(i);
                    self.wait_for(|m| m.get("method").is_none() && m["id"] == id);
                }
            }
        }
    }
}

fn launcher(script: Script, wire: Arc<Wire>) -> Launcher {
    let script = Arc::new(script);
    Arc::new(move |_launch, receive| {
        wire.launches.fetch_add(1, Ordering::SeqCst);
        let (writer, from_client, frames, to_client) = pipe();
        let agent = Agent {
            inbox: VecDeque::new(),
            from_client,
            to_client,
            wire: wire.clone(),
        };
        let script = script.clone();
        std::thread::spawn(move || agent.serve(script));
        Ok(Transport::start(None, writer, frames, "Grok", receive))
    })
}

// ---------- the observer ----------

#[derive(Default)]
struct Seen {
    events: Mutex<Vec<RuntimeEvent>>,
    changed: Condvar,
}

impl Seen {
    fn push(&self, event: RuntimeEvent) {
        self.events.lock().unwrap().push(event);
        self.changed.notify_all();
    }
    fn wait(&self, what: &str, found: impl Fn(&[RuntimeEvent]) -> bool) -> Vec<RuntimeEvent> {
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut events = self.events.lock().unwrap();
        while !found(&events) {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(
                !left.is_zero(),
                "timed out waiting for {what}: {:?}",
                labels(&events)
            );
            events = self.changed.wait_timeout(events, left).unwrap().0;
        }
        events.clone()
    }
    fn finished(&self) -> Vec<RuntimeEvent> {
        self.wait("the turn's end", |e| e.iter().any(is_end))
    }
}

struct Sink(Arc<Seen>);
impl RuntimeEventSink for Sink {
    fn publish(&self, envelope: RuntimeEventEnvelope) -> Result<ApplyOutcome, AppError> {
        self.0.push(envelope.event);
        Ok(ApplyOutcome::Applied)
    }
}

fn is_end(e: &RuntimeEvent) -> bool {
    matches!(
        e,
        RuntimeEvent::TurnFinished
            | RuntimeEvent::TurnFailed(_)
            | RuntimeEvent::ConnectionClosed(_)
    )
}

fn label(e: &RuntimeEvent) -> String {
    match e {
        RuntimeEvent::Capabilities(_) => "capabilities".into(),
        RuntimeEvent::ResumeAnchor(a) => format!("anchor {a}"),
        RuntimeEvent::ResumeDegraded => "resume-degraded".into(),
        RuntimeEvent::PromptDelivered(_) => "delivered".into(),
        RuntimeEvent::AssistantAppend { .. } => "append".into(),
        RuntimeEvent::AssistantChunk { .. } => "chunk".into(),
        RuntimeEvent::AssistantFinal { text, .. } => format!("final {text}"),
        RuntimeEvent::ThinkingStarted { .. } => "think".into(),
        RuntimeEvent::ThinkingFinal { .. } => "thought".into(),
        RuntimeEvent::ToolStarted { tool, .. } => format!("tool {tool}"),
        RuntimeEvent::ToolCompleted {
            meta,
            affects_workspace,
            ..
        } => format!("done {meta} {affects_workspace}"),
        RuntimeEvent::FileTouched { .. } => "touched".into(),
        RuntimeEvent::PermissionAsked { ask, .. } => format!("permission {}", ask.tool_name),
        RuntimeEvent::QuestionAsked { questions, .. } => {
            format!("question {}", questions[0].question)
        }
        RuntimeEvent::Usage {
            context_used_tokens,
            input_tokens,
            ..
        } => format!("usage {context_used_tokens:?} {input_tokens:?}"),
        RuntimeEvent::CommandOutput { command, .. } => format!("output {command}"),
        RuntimeEvent::TurnFinished => "finished".into(),
        RuntimeEvent::TurnFailed(e) => format!("failed {}", e.message),
        RuntimeEvent::ConnectionClosed(e) => format!("closed {}", e.message),
        _ => "other".into(),
    }
}

fn labels(events: &[RuntimeEvent]) -> Vec<String> {
    events.iter().map(label).collect()
}

fn has(events: &[RuntimeEvent], prefix: &str) -> bool {
    events.iter().any(|e| label(e).starts_with(prefix))
}

fn context(resume: Option<&str>) -> TurnContext {
    TurnContext {
        session_id: "s1".into(),
        block_id: "turn".into(),
        text: "do it".into(),
        mode: TurnMode::Normal,
        cwd: "/repo".into(),
        model_id: "grok-4.6".into(),
        effort: None,
        advisor_model: None,
        permission_mode: "default".into(),
        runtime: "native".into(),
        worktree_distro: None,
        account_id: "a".into(),
        allow_git: false,
        orchestrator: false,
        resume: resume.map(str::to_string),
        system_prompt: None,
        extra_args: vec![],
        session_env: Default::default(),
        hameau_declarations: Default::default(),
        response_mode: ResponseMode::Default,
        scope: RuntimeScope {
            session_id: "s1".into(),
            turn_id: "turn".into(),
            generation: 1,
        },
        execution: ExecutionConfig::default(),
    }
}

struct Turn {
    runtime: AcpRuntime,
    wire: Arc<Wire>,
    seen: Arc<Seen>,
    control: Arc<dyn TurnControl>,
}

fn turn(fixture: &str, run: &str, ctx: TurnContext) -> Turn {
    let wire = Arc::new(Wire::default());
    let runtime = AcpRuntime::with_launcher(&PROFILE, launcher(script(fixture, run), wire.clone()));
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(ctx, Arc::new(Sink(seen.clone())))
        .unwrap();
    Turn {
        runtime,
        wire,
        seen,
        control,
    }
}

fn block_of(events: &[RuntimeEvent], kind: &str) -> String {
    events
        .iter()
        .find_map(|e| match e {
            RuntimeEvent::PermissionAsked { block_id, .. } if kind == "permission" => {
                Some(block_id.clone())
            }
            RuntimeEvent::QuestionAsked { block_id, .. } if kind == "question" => {
                Some(block_id.clone())
            }
            _ => None,
        })
        .unwrap()
}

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
    let end = label(events.last().unwrap());
    assert!(
        end.starts_with("closed ") || end.starts_with("failed "),
        "{end}"
    );
    assert!(!has(&events, "finished"));
}

// ---------- through the application layer (criterion 2's stand-in) ----------

#[derive(Default)]
struct Effects(Arc<Seen>);
impl RuntimeEffectPort for Effects {
    fn apply(&self, _: &RuntimeScope, event: RuntimeEvent) -> Result<(), AppError> {
        self.0.push(event);
        Ok(())
    }
}

struct NoRules;
impl PermissionRulePort for NoRules {
    fn remember(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: bool,
    ) -> Result<PermissionRule, AppError> {
        unreachable!("an ACP ask never authors a rule")
    }
}

struct State {
    owner: Mutex<Option<Arc<RuntimeOwner>>>,
}
impl SessionStatePort for State {
    fn snapshot(&self, _: &str) -> Result<SessionSnapshot, AppError> {
        Ok(SessionSnapshot {
            runtime: AgentRuntime::Grok,
            status: "running".into(),
            owner: self.owner.lock().unwrap().clone(),
            settings_revision: 0,
        })
    }
    fn claim_start(
        &self,
        mut ctx: TurnContext,
    ) -> Result<(TurnContext, Arc<RuntimeOwner>), AppError> {
        ctx.scope = RuntimeScope {
            session_id: ctx.session_id.clone(),
            turn_id: ctx.block_id.clone(),
            generation: 1,
        };
        let owner = Arc::new(RuntimeOwner::new(ctx.scope.clone()));
        *self.owner.lock().unwrap() = Some(owner.clone());
        Ok((ctx, owner))
    }
    fn install(&self, _: &RuntimeScope, _: Arc<dyn TurnControl>) -> bool {
        true
    }
    fn claim_close(&self, _: &str) -> Result<Option<Arc<RuntimeOwner>>, AppError> {
        Ok(self.owner.lock().unwrap().take())
    }
    fn dispatch_control(
        &self,
        scope: &RuntimeScope,
        action: &mut dyn FnMut(&RuntimeOwner) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        let owner = self.owner.lock().unwrap().clone();
        let owner = owner
            .filter(|o| o.scope == *scope)
            .ok_or_else(|| AppError::new(ErrorCode::SessionNotRunning, "replaced"))?;
        action(&owner)
    }
    fn compare_settings(&self, _: &str, _: u64, _: SettingsResult) -> Result<(), AppError> {
        Ok(())
    }
}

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
