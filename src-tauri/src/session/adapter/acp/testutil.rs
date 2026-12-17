//! The test harness of the ACP runtime: the runtime against REAL captured traffic (`specs/research/fixtures/
//! acp/`): a fake agent replays a captured run's agent→client lines, waits
//! where the captured client answered, and records everything this client
//! writes — so each test asserts both what Francois shows and what it sends
//! back to the agent.
pub(super) use super::runtime::{AcpRuntime, Launcher};
pub(super) use super::transport::{tests::pipe, Transport};
pub(super) use super::{xai, AcpProfile, LaunchSettings};
pub(super) use crate::ipc::{AppError, ErrorCode};
pub(super) use crate::permissions::PermissionRule;
pub(super) use crate::session::application::*;
pub(super) use crate::session::{AgentRuntime, ResponseMode};
pub(super) use serde_json::{json, Value};
pub(super) use std::collections::VecDeque;
pub(super) use std::sync::atomic::{AtomicUsize, Ordering};
pub(super) use std::sync::{mpsc, Arc, Condvar, Mutex};
pub(super) use std::time::{Duration, Instant};

pub(super) const TURN: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-authenticated-turn.ndjson");
pub(super) const QUESTIONS: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-ask-user-question.ndjson");
pub(super) const CLIENT_IO_OFF: &str =
    include_str!("../../../../../specs/research/fixtures/acp/grok-client-io-off.ndjson");

pub(super) fn no_args(_: &LaunchSettings) -> Vec<String> {
    Vec::new()
}

pub(super) static PROFILE: AcpProfile = AcpProfile {
    runtime: AgentRuntime::Grok,
    agent: "Grok",
    cli: &crate::vendor_cli::GROK,
    args: no_args,
    auth_method: Some("grok.com"),
    plan_mode: Some("plan"),
    extensions: &xai::EXTENSIONS,
    models: &[],
};

// ---------- the fake agent ----------

/// One captured run, from the client's `session/prompt` to the agent's
/// response to it.
pub(super) struct Script {
    session: String,
    prompt_id: Value,
    lines: Vec<(String, Value)>,
}

pub(super) fn script(fixture: &str, run: &str) -> Script {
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
pub(super) struct Wire {
    /// Everything the client wrote, in order, across every launch.
    pub(super) written: Mutex<Vec<Value>>,
    pub(super) launches: AtomicUsize,
    pub(super) resume_fails: std::sync::atomic::AtomicBool,
    /// The error `session/resume` answers with, when set.
    pub(super) resume_error: Mutex<Option<Value>>,
}

impl Wire {
    pub(super) fn written(&self) -> Vec<Value> {
        self.written.lock().unwrap().clone()
    }
    /// The client's reply to the agent's request `id`.
    pub(super) fn reply_to(&self, id: &Value) -> Option<Value> {
        self.written()
            .into_iter()
            .find(|m| m.get("method").is_none() && m["id"] == *id)
    }
    /// Like `reply_to`, for a reply the agent may not have read yet.
    pub(super) fn await_reply(&self, id: &Value) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(reply) = self.reply_to(id) {
                return reply;
            }
            assert!(Instant::now() < deadline, "no reply to {id}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    pub(super) fn await_calls(&self, method: &str) -> Vec<Value> {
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
    pub(super) fn calls(&self, method: &str) -> Vec<Value> {
        self.written()
            .into_iter()
            .filter(|m| m["method"] == method)
            .collect()
    }
}

pub(super) struct Agent {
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
                    let error = self.wire.resume_error.lock().unwrap().clone();
                    if let Some(error) = error {
                        self.send(&json!({"jsonrpc":"2.0","id":id,"error":error}));
                    } else if self.wire.resume_fails.load(Ordering::SeqCst) {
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

pub(super) fn launcher(script: Script, wire: Arc<Wire>) -> Launcher {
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
pub(super) struct Seen {
    events: Mutex<Vec<RuntimeEvent>>,
    changed: Condvar,
}

impl Seen {
    pub(super) fn push(&self, event: RuntimeEvent) {
        self.events.lock().unwrap().push(event);
        self.changed.notify_all();
    }
    pub(super) fn wait(
        &self,
        what: &str,
        found: impl Fn(&[RuntimeEvent]) -> bool,
    ) -> Vec<RuntimeEvent> {
        // Generous: the live test waits on a real model behind a rate limit.
        let deadline = Instant::now() + Duration::from_secs(60);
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
    pub(super) fn finished(&self) -> Vec<RuntimeEvent> {
        self.wait("the turn's end", |e| e.iter().any(is_end))
    }
}

pub(super) struct Sink(pub(super) Arc<Seen>);
impl RuntimeEventSink for Sink {
    fn publish(&self, envelope: RuntimeEventEnvelope) -> Result<ApplyOutcome, AppError> {
        self.0.push(envelope.event);
        Ok(ApplyOutcome::Applied)
    }
}

pub(super) fn is_end(e: &RuntimeEvent) -> bool {
    matches!(
        e,
        RuntimeEvent::TurnFinished
            | RuntimeEvent::TurnFailed(_)
            | RuntimeEvent::ConnectionClosed(_)
    )
}

pub(super) fn label(e: &RuntimeEvent) -> String {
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

pub(super) fn labels(events: &[RuntimeEvent]) -> Vec<String> {
    events.iter().map(label).collect()
}

pub(super) fn has(events: &[RuntimeEvent], prefix: &str) -> bool {
    events.iter().any(|e| label(e).starts_with(prefix))
}

pub(super) fn context(resume: Option<&str>) -> TurnContext {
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

pub(super) struct Turn {
    pub(super) runtime: AcpRuntime,
    pub(super) wire: Arc<Wire>,
    pub(super) seen: Arc<Seen>,
    pub(super) control: Arc<dyn TurnControl>,
}

pub(super) fn turn(fixture: &str, run: &str, ctx: TurnContext) -> Turn {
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

pub(super) fn block_of(events: &[RuntimeEvent], kind: &str) -> String {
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

// ---------- review fixes ----------

pub(super) type Reply = mpsc::Sender<Option<String>>;

/// A hand-written agent: `handle` sees each client message on the agent's
/// thread and answers through the sender.
pub(super) fn fake(
    handle: impl Fn(&Value, &Reply) + Send + Sync + 'static,
) -> (Launcher, Arc<Mutex<Vec<Value>>>) {
    let written = Arc::new(Mutex::new(Vec::new()));
    let handle = Arc::new(handle);
    let log = written.clone();
    let launcher: Launcher = Arc::new(move |_launch, receive| {
        let (writer, from_client, frames, to_client) = pipe();
        let handle = handle.clone();
        let log = log.clone();
        std::thread::spawn(move || {
            while let Ok(m) = from_client.recv() {
                log.lock().unwrap().push(m.clone());
                handle(&m, &to_client);
            }
        });
        Ok(Transport::start(None, writer, frames, "Grok", receive))
    });
    (launcher, written)
}

pub(super) fn answer(to: &Reply, id: &Value, result: Value) {
    let _ = to.send(Some(
        json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string(),
    ));
}

pub(super) fn handshake(m: &Value, to: &Reply) -> bool {
    let id = m["id"].clone();
    match m["method"].as_str() {
        Some("initialize") => answer(
            to,
            &id,
            json!({"protocolVersion": 1, "agentCapabilities": {}}),
        ),
        Some("session/new") => answer(to, &id, json!({"sessionId": "S"})),
        _ => return false,
    }
    true
}

// ---------- through the application layer (criterion 2's stand-in) ----------

#[derive(Default)]
pub(super) struct Effects(pub(super) Arc<Seen>);
impl RuntimeEffectPort for Effects {
    fn apply(&self, _: &RuntimeScope, event: RuntimeEvent) -> Result<(), AppError> {
        self.0.push(event);
        Ok(())
    }
}

pub(super) struct NoRules;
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

pub(super) struct State {
    pub(super) owner: Mutex<Option<Arc<RuntimeOwner>>>,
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
