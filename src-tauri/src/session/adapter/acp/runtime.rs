//! The session-owned ACP runtime: one agent child kept across turns, the
//! turn in flight, and the asks it has parked.
//!
//! Threads: the transport's reader delivers agent traffic (`receive`) and
//! never waits on the user; each turn runs its handshake and its
//! `session/prompt` on a thread of its own (`run`), which also publishes the
//! turn's end once the prompt's response arrives — after every `session/
//! update` the reader delivered before it. Controls (`Control`) answer from
//! the application's thread. No lock is held while publishing.
use super::protocol::{RequestId, METHOD_NOT_FOUND};
use super::requests::{auto_reply, Ledger, Reply};
use super::translate::{usage_event, Translator};
use super::transport::{self, Inbound, Launch, Receiver, Transport};
use super::{AcpProfile, LaunchSettings};
use crate::ids::uuid;
use crate::ipc::{AppError, ErrorCode};
use crate::session::application::{
    ControlAck, PendingCounts, PermissionDecision, RuntimeEvent, RuntimeEventSink, RuntimePort,
    RuntimeScope, SequencedSink, SessionRuntime, TurnContext, TurnControl, TurnMode,
};
use crate::session::CommandCard;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

const HANDSHAKE: Duration = Duration::from_secs(60);
const CONTROL: Duration = Duration::from_secs(30);
/// How long a stopped turn may take to end before its child is closed — an
/// agent that ignores `session/cancel` must not leave the session busy forever.
const STOP_GRACE: Duration = Duration::from_secs(10);

pub(crate) type Launcher =
    Arc<dyn Fn(Launch<'_>, Receiver) -> Result<Arc<Transport>, AppError> + Send + Sync>;

pub(crate) struct AcpRuntime {
    inner: Arc<Inner>,
}

struct Inner {
    profile: &'static AcpProfile,
    launcher: Launcher,
    stop_grace: Duration,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    closed: bool,
    /// Bumped per spawn: traffic from a replaced child is ignored.
    serial: u64,
    connection: Option<Connection>,
    /// A one-off notice the next turn publishes before anything else.
    notice: Option<String>,
    turn: Option<Turn>,
}

struct Connection {
    serial: u64,
    transport: Arc<Transport>,
    settings: LaunchSettings,
    environment: Vec<(String, String)>,
    capabilities: Value,
    /// The agent session open on this child, once `new`/`resume`/`load` ran.
    session: Option<String>,
}

struct Turn {
    scope: RuntimeScope,
    emitter: Arc<SequencedSink>,
    translator: Translator<fn() -> String>,
    ledger: Ledger,
    permission_mode: String,
    cwd: String,
    /// The agent session this turn prompts, once known.
    session: Option<String>,
    /// `session/load` replays history as updates; they are not this turn's.
    replaying: bool,
    stopping: bool,
    finished: bool,
}

impl AcpRuntime {
    pub(crate) fn new(profile: &'static AcpProfile) -> Self {
        Self::with_launcher(profile, Arc::new(Transport::spawn))
    }

    pub(crate) fn with_launcher(profile: &'static AcpProfile, launcher: Launcher) -> Self {
        Self {
            inner: Arc::new(Inner {
                profile,
                launcher,
                stop_grace: STOP_GRACE,
                state: Mutex::new(State::default()),
            }),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_stop_grace(
        profile: &'static AcpProfile,
        launcher: Launcher,
        grace: Duration,
    ) -> Self {
        let mut runtime = Self::with_launcher(profile, launcher);
        Arc::get_mut(&mut runtime.inner).unwrap().stop_grace = grace;
        runtime
    }

    /// Publish `text` as a notice at the start of the next turn.
    pub(crate) fn queue_notice(&self, text: &str) {
        self.inner.state.lock().unwrap().notice = Some(text.to_string());
    }
}

impl RuntimePort for AcpRuntime {
    fn preflight(&self, ctx: &TurnContext) -> Result<(), AppError> {
        if ctx.mode == TurnMode::Compact {
            return Err(AppError::new(
                ErrorCode::RuntimeUnsupported,
                format!(
                    "Compaction is not available in {} sessions",
                    self.inner.profile.agent
                ),
            ));
        }
        if self.inner.state.lock().unwrap().closed {
            return Err(transport::unavailable(self.inner.profile.agent));
        }
        Ok(())
    }

    fn begin_turn(
        &self,
        ctx: TurnContext,
        sink: Arc<dyn RuntimeEventSink>,
    ) -> Result<Arc<dyn TurnControl>, AppError> {
        self.preflight(&ctx)?;
        let emitter = Arc::new(SequencedSink::new(ctx.scope.clone(), sink));
        {
            let mut state = self.inner.state.lock().unwrap();
            if state.closed {
                return Err(transport::unavailable(self.inner.profile.agent));
            }
            if state.turn.as_ref().is_some_and(|turn| !turn.finished) {
                return Err(AppError::new(
                    ErrorCode::SessionBusy,
                    format!(
                        "{} is still completing the previous turn",
                        self.inner.profile.agent
                    ),
                ));
            }
            state.turn = Some(Turn {
                scope: ctx.scope.clone(),
                emitter,
                translator: Translator::new(uuid as fn() -> String, &ctx.cwd, &ctx.runtime),
                ledger: Ledger::default(),
                permission_mode: ctx.permission_mode.clone(),
                cwd: ctx.cwd.clone(),
                session: None,
                replaying: false,
                stopping: false,
                finished: false,
            });
        }
        let inner = self.inner.clone();
        let scope = ctx.scope.clone();
        std::thread::spawn(move || {
            let result = inner.drive(&ctx);
            inner.finish(&ctx.scope, result);
        });
        Ok(Arc::new(Control {
            inner: Arc::downgrade(&self.inner),
            scope,
        }))
    }
}

impl SessionRuntime for AcpRuntime {
    fn close(&self) {
        self.inner.close();
    }
}

impl Drop for AcpRuntime {
    fn drop(&mut self) {
        self.inner.close();
    }
}

/// Where a turn's handshake stopped short of a prompt.
enum Early {
    /// The turn was stopped before its prompt was sent.
    Stopped,
    /// The sink no longer wants this turn.
    Abandoned,
}

type Driven = Result<Result<Value, Early>, AppError>;

impl Inner {
    fn close(&self) {
        let transport = {
            let mut state = self.state.lock().unwrap();
            state.closed = true;
            if let Some(turn) = &mut state.turn {
                turn.finished = true;
            }
            state.connection.take().map(|c| c.transport)
        };
        if let Some(transport) = transport {
            transport.close();
        }
    }

    /// The emitter of the live turn `scope` names.
    fn emitter(&self, scope: &RuntimeScope) -> Option<Arc<SequencedSink>> {
        let state = self.state.lock().unwrap();
        state
            .turn
            .as_ref()
            .filter(|turn| &turn.scope == scope && !turn.finished)
            .map(|turn| turn.emitter.clone())
    }

    fn publish(&self, scope: &RuntimeScope, event: RuntimeEvent) -> Result<(), Early> {
        let emitter = self.emitter(scope).ok_or(Early::Abandoned)?;
        if emitter.send(event) {
            Ok(())
        } else {
            Err(Early::Abandoned)
        }
    }

    /// The child for these settings: the live one when nothing that shapes
    /// its argv or environment changed, a fresh one otherwise.
    fn connection(
        self: &Arc<Self>,
        ctx: &TurnContext,
    ) -> Result<(Arc<Transport>, Value, Option<String>), AppError> {
        let settings = LaunchSettings {
            model: ctx.model_id.clone(),
            effort: ctx.effort.clone(),
            permission_mode: ctx.permission_mode.clone(),
        };
        let environment =
            crate::session::child_env::process_identity_env(&ctx.execution.environment);
        let (stale, serial) = {
            let mut state = self.state.lock().unwrap();
            if state.closed {
                return Err(transport::unavailable(self.profile.agent));
            }
            if let Some(live) = &state.connection {
                if live.settings == settings
                    && live.environment == environment
                    && !live.transport.is_closed()
                {
                    return Ok((
                        live.transport.clone(),
                        live.capabilities.clone(),
                        live.session.clone(),
                    ));
                }
            }
            state.serial += 1;
            (state.connection.take(), state.serial)
        };
        if let Some(stale) = stale {
            stale.transport.close();
        }
        let weak = Arc::downgrade(self);
        let receive: Receiver = Arc::new(move |inbound| {
            if let Some(inner) = weak.upgrade() {
                inner.receive(serial, inbound);
            }
        });
        let args = (self.profile.args)(&settings);
        let program = self.profile.cli.program();
        // The CLI row's own variables first, so the session's environment
        // (its account home included) wins on any shared key.
        let launch_env: Vec<(String, String)> = self
            .profile
            .cli
            .env
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .chain(ctx.execution.environment.iter().cloned())
            .collect();
        let transport = (self.launcher)(
            Launch {
                program: &program,
                args: &args,
                cwd: &ctx.cwd,
                environment: &launch_env,
                agent: self.profile.agent,
                install_hint: self.profile.cli.install_hint,
            },
            receive,
        )?;
        let capabilities = self.handshake(&transport)?;
        let mut state = self.state.lock().unwrap();
        if state.closed || state.serial != serial {
            drop(state);
            transport.close();
            return Err(transport::unavailable(self.profile.agent));
        }
        state.connection = Some(Connection {
            serial,
            transport: transport.clone(),
            settings,
            environment,
            capabilities: capabilities.clone(),
            session: None,
        });
        Ok((transport, capabilities, None))
    }

    /// `initialize`, then `authenticate` when the profile names a method the
    /// agent offers. Returns the agent's capabilities.
    fn handshake(&self, transport: &Transport) -> Result<Value, AppError> {
        let deadline = || Some(Instant::now() + HANDSHAKE);
        let init = transport.call(
            "initialize",
            json!({
                "protocolVersion": 1,
                // No fs, no terminal: the agent does its own I/O in its own
                // sandbox (see mod.rs).
                "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
                "clientInfo": {"name": "francois", "version": env!("CARGO_PKG_VERSION")},
            }),
            deadline(),
        )?;
        if init.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
            transport.close();
            return Err(AppError::new(
                ErrorCode::RuntimeUnsupported,
                format!(
                    "{} speaks an unsupported ACP protocol version",
                    self.profile.agent
                ),
            ));
        }
        if let Some(method) = self.profile.auth_method {
            let offered = init
                .get("authMethods")
                .and_then(Value::as_array)
                .is_some_and(|methods| {
                    methods
                        .iter()
                        .any(|m| m.get("id").and_then(Value::as_str) == Some(method))
                });
            if offered {
                transport
                    .call("authenticate", json!({"methodId": method}), deadline())
                    .map_err(|error| {
                        AppError::new(
                            ErrorCode::AccountNotAuthenticated,
                            format!(
                                "This session's account is not signed in to {}: {}",
                                self.profile.agent, error.message
                            ),
                        )
                    })?;
            }
        }
        Ok(init
            .get("agentCapabilities")
            .cloned()
            .unwrap_or(Value::Null))
    }

    fn drive(self: &Arc<Self>, ctx: &TurnContext) -> Driven {
        let scope = &ctx.scope;
        let (transport, capabilities, live_session) = self.connection(ctx)?;
        if let Err(early) = self.publish(
            scope,
            RuntimeEvent::Capabilities(crate::session::adapter::native_capabilities(
                self.profile.runtime,
            )),
        ) {
            return Ok(Err(early));
        }
        let notice = self.state.lock().unwrap().notice.take();
        if let Some(text) = notice {
            if let Err(early) = self.publish(
                scope,
                RuntimeEvent::CommandOutput {
                    block_id: uuid(),
                    command: "notice".into(),
                    card: CommandCard::Notice { text },
                },
            ) {
                return Ok(Err(early));
            }
        }
        let session = match self.open_session(ctx, &transport, &capabilities, live_session)? {
            Ok(session) => session,
            Err(early) => return Ok(Err(early)),
        };
        {
            let mut state = self.state.lock().unwrap();
            if let Some(connection) = state
                .connection
                .as_mut()
                .filter(|c| Arc::ptr_eq(&c.transport, &transport))
            {
                connection.session = Some(session.clone());
            }
            let Some(turn) = state.turn.as_mut().filter(|t| &t.scope == scope) else {
                return Ok(Err(Early::Abandoned));
            };
            turn.session = Some(session.clone());
            if turn.stopping {
                return Ok(Err(Early::Stopped));
            }
        }
        if ctx.permission_mode == "plan" {
            if let Some(mode) = self.profile.plan_mode {
                // Best effort: `read-only` still holds if the agent refuses.
                let _ = transport.call(
                    "session/set_mode",
                    json!({"sessionId": session, "modeId": mode}),
                    Some(Instant::now() + CONTROL),
                );
            }
        }
        if let Err(early) = self.publish(scope, RuntimeEvent::PromptDelivered(ctx.response_mode)) {
            return Ok(Err(early));
        }
        let text =
            crate::session::prefixed_prompt(ctx.execution.response_prefix.as_deref(), &ctx.text);
        let sent = transport.send(
            "session/prompt",
            json!({"sessionId": session, "prompt": [{"type": "text", "text": text}]}),
        )?;
        // A Stop that landed after the check above sent its `session/cancel`
        // while no prompt was in flight, and the agent ignored it: send it
        // again now that the prompt is the agent's.
        let raced = self
            .state
            .lock()
            .unwrap()
            .turn
            .as_ref()
            .is_some_and(|t| &t.scope == scope && t.stopping);
        if raced {
            let _ = transport.notify("session/cancel", json!({"sessionId": session}));
        }
        Ok(Ok(transport.wait(sent, None)?))
    }

    /// The agent session this turn prompts: the live one when it is the
    /// session's anchor, else the anchor resumed (or loaded), else a new one.
    /// A saved anchor the agent cannot reopen starts fresh and says so
    /// (`ResumeDegraded`) rather than leave the session unusable.
    fn open_session(
        &self,
        ctx: &TurnContext,
        transport: &Transport,
        capabilities: &Value,
        live: Option<String>,
    ) -> Result<Result<String, Early>, AppError> {
        let scope = &ctx.scope;
        if let (Some(live), Some(anchor)) = (&live, &ctx.resume) {
            if live == anchor {
                return Ok(Ok(live.clone()));
            }
        }
        let params = |id: Option<&str>| {
            let mut params = json!({"cwd": ctx.cwd, "mcpServers": []});
            if let Some(id) = id {
                params["sessionId"] = json!(id);
            }
            params
        };
        if let Some(anchor) = ctx.resume.as_deref() {
            let resume = capabilities
                .pointer("/sessionCapabilities/resume")
                .is_some();
            let load = capabilities.get("loadSession").and_then(Value::as_bool) == Some(true);
            let method = if resume {
                Some("session/resume")
            } else if load {
                Some("session/load")
            } else {
                None
            };
            if let Some(method) = method {
                self.set_replaying(scope, method == "session/load");
                let reopened = transport.call(
                    method,
                    params(Some(anchor)),
                    Some(Instant::now() + HANDSHAKE),
                );
                self.set_replaying(scope, false);
                match reopened {
                    Ok(_) => return Ok(Ok(anchor.to_string())),
                    Err(error) if transport.is_closed() => return Err(error),
                    Err(_) => {}
                }
            }
            if let Err(early) = self.publish(scope, RuntimeEvent::ResumeDegraded) {
                return Ok(Err(early));
            }
        }
        let created = transport.call(
            "session/new",
            params(None),
            Some(Instant::now() + HANDSHAKE),
        )?;
        let session = created
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::RuntimeProtocolError,
                    format!("{} opened a session without an id", self.profile.agent),
                )
            })?;
        if let Err(early) = self.publish(scope, RuntimeEvent::ResumeAnchor(session.clone())) {
            return Ok(Err(early));
        }
        Ok(Ok(session))
    }

    fn set_replaying(&self, scope: &RuntimeScope, replaying: bool) {
        if let Some(turn) = self
            .state
            .lock()
            .unwrap()
            .turn
            .as_mut()
            .filter(|t| &t.scope == scope)
        {
            turn.replaying = replaying;
        }
    }

    /// The turn's end, published once.
    fn finish(&self, scope: &RuntimeScope, result: Driven) {
        let (emitter, closing, replies, transport, stopping) = {
            let mut state = self.state.lock().unwrap();
            let transport = state.connection.as_ref().map(|c| c.transport.clone());
            let Some(turn) = state
                .turn
                .as_mut()
                .filter(|t| &t.scope == scope && !t.finished)
            else {
                return;
            };
            turn.finished = true;
            let closing = turn.translator.close();
            let (_, _, replies) = turn.ledger.drain(self.profile.extensions);
            (
                turn.emitter.clone(),
                closing,
                replies,
                transport,
                turn.stopping,
            )
        };
        write_replies(transport.as_deref(), replies);
        for event in closing {
            if !emitter.send(event) {
                return;
            }
        }
        let end = match result {
            Ok(Err(Early::Abandoned)) => return,
            Ok(Err(Early::Stopped)) => RuntimeEvent::TurnFinished,
            Ok(Ok(response)) => {
                if let Some(usage) = usage_event((self.profile.extensions.usage)(&response)) {
                    if !emitter.send(usage) {
                        return;
                    }
                }
                // `cancelled` ends a stopped turn AND a turn whose permission
                // the user denied (Grok ends it without being asked): both are
                // the user's own choice, never a failure.
                match response.get("stopReason").and_then(Value::as_str) {
                    Some("refusal") => RuntimeEvent::TurnFailed(AppError::new(
                        ErrorCode::Internal,
                        format!("{} refused this request", self.profile.agent),
                    )),
                    _ => RuntimeEvent::TurnFinished,
                }
            }
            Err(_) if stopping => RuntimeEvent::TurnFinished,
            Err(error) => RuntimeEvent::TurnFailed(failure(error)),
        };
        emitter.send(end);
    }

    fn receive(self: &Arc<Self>, serial: u64, inbound: Inbound) {
        let transport = {
            let state = self.state.lock().unwrap();
            match &state.connection {
                Some(connection) if connection.serial == serial => connection.transport.clone(),
                _ => return,
            }
        };
        match inbound {
            Inbound::Notification { method, params } => {
                if method == "session/update" {
                    self.update(&params);
                }
            }
            Inbound::Request { id, method, params } => {
                if method == "session/request_permission" {
                    self.permission(&transport, id, &params);
                } else if self.profile.extensions.question_method == Some(method.as_str()) {
                    self.question(&transport, id, &params);
                } else {
                    // fs/*, terminal/* (never advertised) and unknown extensions.
                    transport.reply_error(
                        &id,
                        METHOD_NOT_FOUND,
                        &format!("Method not found: {method}"),
                    );
                }
            }
            Inbound::Closed(error) => self.lost(serial, error),
        }
    }

    fn update(self: &Arc<Self>, params: &Value) {
        let (emitter, scope, events) = {
            let mut state = self.state.lock().unwrap();
            let Some(turn) = state.turn.as_mut().filter(|t| !t.finished && !t.replaying) else {
                return;
            };
            if turn.session.as_deref() != params.get("sessionId").and_then(Value::as_str) {
                return;
            }
            let Some(update) = params.get("update") else {
                return;
            };
            let events = turn.translator.update(update, self.profile.extensions);
            (turn.emitter.clone(), turn.scope.clone(), events)
        };
        self.publish_all(&emitter, &scope, events);
    }

    /// Publish in order; when the application no longer takes this turn's
    /// events, stop the agent's turn too rather than let it run unseen with
    /// asks nobody can answer.
    fn publish_all(
        self: &Arc<Self>,
        emitter: &SequencedSink,
        scope: &RuntimeScope,
        events: Vec<RuntimeEvent>,
    ) {
        for event in events {
            if !emitter.send(event) {
                self.stop(scope, false);
                return;
            }
        }
    }

    /// Stop `scope`'s turn: answer every open ask `cancelled` (ACP requires
    /// it), send `session/cancel`, and close the child if the turn has not
    /// ended `stop_grace` later — or at once when `hard`.
    fn stop(self: &Arc<Self>, scope: &RuntimeScope, hard: bool) {
        let (transport, session, replies) = {
            let mut state = self.state.lock().unwrap();
            let transport = state.connection.as_ref().map(|c| c.transport.clone());
            let Some(turn) = state
                .turn
                .as_mut()
                .filter(|t| &t.scope == scope && !t.finished)
            else {
                return;
            };
            turn.stopping = true;
            let (_, _, replies) = turn.ledger.drain(self.profile.extensions);
            (transport, turn.session.clone(), replies)
        };
        write_replies(transport.as_deref(), replies);
        let Some(transport) = transport else {
            return;
        };
        if let Some(session) = session {
            let _ = transport.notify("session/cancel", json!({"sessionId": session}));
        }
        if hard {
            transport.close();
            return;
        }
        let weak = Arc::downgrade(self);
        let scope = scope.clone();
        let grace = self.stop_grace;
        std::thread::spawn(move || {
            std::thread::sleep(grace);
            let Some(inner) = weak.upgrade() else {
                return;
            };
            let running = inner
                .state
                .lock()
                .unwrap()
                .turn
                .as_ref()
                .is_some_and(|t| t.scope == scope && !t.finished);
            if running {
                // A deliberate close: the prompt's waiter is released, and the
                // stopped turn finishes; the next turn respawns the child.
                transport.close();
            }
        });
    }

    fn permission(self: &Arc<Self>, transport: &Transport, id: RequestId, params: &Value) {
        let cancelled = json!({"outcome": {"outcome": "cancelled"}});
        let parked = {
            let mut state = self.state.lock().unwrap();
            let Some(turn) = state.turn.as_mut().filter(|t| !t.finished && !t.stopping) else {
                drop(state);
                let _ = transport.reply(&id, cancelled);
                return;
            };
            if let Some(reply) = auto_reply(&turn.permission_mode, params) {
                drop(state);
                let _ = transport.reply(&id, reply);
                return;
            }
            let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
            let (mut events, tool_name) = turn
                .translator
                .ensure_tool(&tool_call, self.profile.extensions);
            let block_id = uuid();
            let cwd = turn.cwd.clone();
            let asked =
                turn.ledger
                    .permission(block_id.clone(), id.clone(), params, tool_name, &cwd);
            if let Some(ask) = &asked {
                events.push(RuntimeEvent::PermissionAsked {
                    block_id,
                    ask: ask.clone(),
                });
            }
            (
                turn.emitter.clone(),
                turn.scope.clone(),
                events,
                asked.is_some(),
            )
        };
        let (emitter, scope, events, asked) = parked;
        // The card it is about opens either way, so its later completion
        // settles a card that exists.
        self.publish_all(&emitter, &scope, events);
        if !asked {
            // Nothing the card could answer: settle it at once.
            let _ = transport.reply(&id, cancelled);
        }
    }

    fn question(self: &Arc<Self>, transport: &Transport, id: RequestId, params: &Value) {
        let extensions = self.profile.extensions;
        let parked = (|| {
            let questions = (extensions.parse_questions)(params)?;
            let mut state = self.state.lock().unwrap();
            let turn = state.turn.as_mut().filter(|t| !t.finished && !t.stopping)?;
            let block_id = uuid();
            turn.ledger
                .question(block_id.clone(), id.clone(), questions.clone());
            let mut events = Vec::new();
            // A question closes the prose before it, like a tool call does.
            events.extend(turn.translator.interject());
            events.push(RuntimeEvent::QuestionAsked {
                block_id,
                questions,
                blocking: None,
            });
            Some((turn.emitter.clone(), turn.scope.clone(), events))
        })();
        let Some((emitter, scope, events)) = parked else {
            let _ = transport.reply(&id, (extensions.cancel_question)());
            return;
        };
        self.publish_all(&emitter, &scope, events);
    }

    /// The child died. A turn in flight ends `ConnectionClosed` (which also
    /// releases the session's binding); an idle session just respawns on its
    /// next turn.
    fn lost(&self, serial: u64, error: AppError) {
        let ending = {
            let mut state = self.state.lock().unwrap();
            if state
                .connection
                .as_ref()
                .is_some_and(|c| c.serial == serial)
            {
                state.connection = None;
            }
            state.turn.as_mut().filter(|t| !t.finished).map(|turn| {
                turn.finished = true;
                let closing = turn.translator.close();
                turn.ledger.drain(self.profile.extensions);
                (turn.emitter.clone(), closing, turn.stopping)
            })
        };
        let Some((emitter, closing, stopping)) = ending else {
            return;
        };
        for event in closing {
            if !emitter.send(event) {
                return;
            }
        }
        emitter.send(if stopping {
            RuntimeEvent::TurnFinished
        } else {
            RuntimeEvent::ConnectionClosed(error)
        });
    }
}

fn write_replies(transport: Option<&Transport>, replies: Vec<Reply>) {
    if let Some(transport) = transport {
        for (id, result) in replies {
            let _ = transport.reply(&id, result);
        }
    }
}

/// A rate limit keeps the code the session-level failure path gives it.
fn failure(error: AppError) -> AppError {
    if crate::session::status::is_transient_failure(&error.message) {
        AppError::new(ErrorCode::UsageLimit, error.message)
    } else {
        error
    }
}

/// The live turn's controls. Every answer is written before it is
/// acknowledged, so `Applied` means the agent has the decision.
pub(crate) struct Control {
    inner: Weak<Inner>,
    scope: RuntimeScope,
}

impl Control {
    /// Under the lock: claim from the live turn's ledger; outside it: write.
    fn claim(
        &self,
        claim: impl FnOnce(&mut Ledger, &'static AcpProfile) -> Result<Reply, ControlAck>,
    ) -> ControlAck {
        let Some(inner) = self.inner.upgrade() else {
            return ControlAck::NotPending;
        };
        let (reply, transport) = {
            let mut state = inner.state.lock().unwrap();
            let transport = state.connection.as_ref().map(|c| c.transport.clone());
            let Some(turn) = state
                .turn
                .as_mut()
                .filter(|t| t.scope == self.scope && !t.finished)
            else {
                return ControlAck::NotPending;
            };
            match claim(&mut turn.ledger, inner.profile) {
                Ok(reply) => (reply, transport),
                Err(ack) => return ack,
            }
        };
        let Some(transport) = transport else {
            return ControlAck::ChannelClosed;
        };
        match transport.reply(&reply.0, reply.1) {
            Ok(()) => ControlAck::Applied,
            Err(_) => ControlAck::ChannelClosed,
        }
    }
}

impl TurnControl for Control {
    /// `session/cancel`, after answering every open ask `cancelled` (ACP
    /// requires the client to settle them). The prompt then ends
    /// `stopReason: "cancelled"`.
    fn interrupt(&self) {
        if let Some(inner) = self.inner.upgrade() {
            inner.stop(&self.scope, false);
        }
    }

    /// A turn that must end now: stop it and close the child (the next turn
    /// respawns it and resumes the session). An ended turn's child is the
    /// session's and stays.
    fn kill(&self) {
        if let Some(inner) = self.inner.upgrade() {
            inner.stop(&self.scope, true);
        }
    }

    fn answer_question(&self, id: &str, answers: &Value) -> ControlAck {
        self.claim(|ledger, profile| ledger.claim_answer(id, answers, profile.extensions))
    }

    fn decide_permission(&self, id: &str, decision: PermissionDecision) -> ControlAck {
        self.claim(|ledger, _| ledger.claim_permission(id, decision))
    }

    /// No rule is ever authored for an ACP ask (permission-guardrails FR-7).
    fn pending_permission_pattern(&self, _id: &str) -> Option<String> {
        None
    }

    fn pending_counts(&self) -> PendingCounts {
        let Some(inner) = self.inner.upgrade() else {
            return PendingCounts::default();
        };
        let state = inner.state.lock().unwrap();
        let mut counts = PendingCounts::default();
        if let Some(turn) = state
            .turn
            .as_ref()
            .filter(|t| t.scope == self.scope && !t.finished)
        {
            let (questions, permissions) = turn.ledger.counts();
            counts.questions = questions;
            counts.permissions = permissions;
        }
        counts
    }

    fn drain_pending(&self) -> (Vec<String>, Vec<String>) {
        let Some(inner) = self.inner.upgrade() else {
            return (vec![], vec![]);
        };
        let (questions, permissions, replies, transport) = {
            let mut state = inner.state.lock().unwrap();
            let transport = state.connection.as_ref().map(|c| c.transport.clone());
            let Some(turn) = state.turn.as_mut().filter(|t| t.scope == self.scope) else {
                return (vec![], vec![]);
            };
            let (q, p, r) = turn.ledger.drain(inner.profile.extensions);
            (q, p, r, transport)
        };
        write_replies(transport.as_deref(), replies);
        (questions, permissions)
    }
}
