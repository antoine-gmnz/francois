//! The Francois agent loop's orchestration (specs/multi-provider-openai.md
//! §3/§4/§6/§7/§9): `OpenAiAdapter`/`FrancoisTurnHandle` (the `SessionAdapter`/
//! `TurnControl` implementations, seam FR-1..FR-10) and the round-trip loop
//! that wires the sibling modules together — `gate` (FR-9..FR-13),
//! `tools` (FR-14/FR-15), `wire` (FR-3..FR-7), `thread` (FR-16/FR-17),
//! `skills` (FR-23..FR-27) and `blocks` (the loop's own pure decision +
//! block-emission helpers).
//!
//! **The permission park.** The Claude path answers a gated call over a pipe;
//! this runtime has no pipe, so the loop thread blocks on a `Condvar` per
//! parked ask until `TurnControl::decide_permission` claims and decides it
//! (mirrors `session/stdio.rs`'s park half exactly — build the ask, buffer +
//! persist the pending card, emit `permission.asked`, refresh the parked
//! status) or `interrupt`/`kill` wakes every currently-parked wait so the loop
//! can unwind (FR-8). Removal from `pending` is the SAME exactly-once claim
//! discipline the Claude path's pending maps use (`stdio::claim_pending`,
//! reused here).
//!
//! **No async runtime.** `ureq` (blocking) is this crate's only HTTP client;
//! the loop runs on a spawned `std::thread`, the same shape
//! `ClaudeCodeAdapter::begin_turn` already uses for its NDJSON reader.

use super::adapter::not_an_endpoint_error;
use super::*;
use crate::ipc::ErrorCode;
use crate::session::application::{RuntimeEvent, RuntimeEventSink, RuntimePort, SequencedSink};
use crate::session::*;

use crate::ipc::AppError;
use crate::permissions::PermissionRule;
use serde_json::Value;
use std::collections::HashMap;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The Francois runtime as the application layer starts it. `app` serves the
/// reads the loop needs (the account's endpoint and key, the persisted rules,
/// the thread file, the installed skills); every effect on the session goes
/// through the sink instead.
pub(crate) struct OpenAiPort {
    pub(crate) app: AppHandle,
}

impl RuntimePort for OpenAiPort {
    /// FR-2: unknown account, wrong kind, or no endpoint payload are ALL
    /// exactly what `endpoint_of` returns `None` for — one check covers the
    /// whole preflight, no I/O.
    fn preflight(&self, ctx: &TurnContext) -> Result<(), AppError> {
        OpenAiAdapter.preflight(&self.app, ctx)
    }

    fn begin_turn(
        &self,
        ctx: TurnContext,
        sink: Arc<dyn RuntimeEventSink>,
    ) -> Result<Arc<dyn TurnControl>, AppError> {
        let Some((endpoint, config_dir)) = crate::account::endpoint_of(&self.app, &ctx.account_id)
        else {
            return Err(not_an_endpoint_error());
        };
        let handle = Arc::new(FrancoisTurnHandle {
            interrupted: Arc::new(AtomicBool::new(false)),
            pending: Arc::new(Mutex::new(HashMap::new())),
        });
        let thread_handle = handle.clone();
        let app = self.app.clone();
        let out = SequencedSink::new(ctx.scope.clone(), sink);
        std::thread::spawn(move || {
            run_loop(app, thread_handle, out, ctx, endpoint.base_url, config_dir)
        });
        Ok(handle)
    }
}

// ---------- the parked ask ----------

/// One tool call parked on a permission card, waiting for
/// `TurnControl::decide_permission` (or `interrupt`) to resolve it. `pattern`
/// is the FR-11 peek `pending_permission_pattern` reads; `state`/`cv` are the
/// park itself — this runtime's answer to "no pipe to answer over".
struct ParkedAsk {
    pattern: String,
    state: Mutex<ParkState>,
    cv: Condvar,
}

#[derive(Clone, Copy)]
enum ParkState {
    Pending,
    Decided(PermissionDecision),
}

/// FR-2/FR-8: the `TurnControl` this runtime's turns hand back. No `Child`, no
/// stdin — `interrupted` gates the round-trip loop and every wait,
/// `pending` is the (single) parked-ask map, keyed by block id.
struct FrancoisTurnHandle {
    interrupted: Arc<AtomicBool>,
    pending: Arc<Mutex<HashMap<String, Arc<ParkedAsk>>>>,
}

impl TurnControl for FrancoisTurnHandle {
    fn interrupt(&self) {
        self.interrupted.store(true, Ordering::SeqCst);
        // Wake every currently-parked wait so it can notice the flag and
        // unwind (FR-8) — a wait that started AFTER this runs still observes
        // the flag on its own first check, so no wakeup is required for it.
        for entry in self.pending.lock().unwrap().values() {
            entry.cv.notify_all();
        }
    }

    fn kill(&self) {
        // FR-2: there is no child process to kill — same signal as interrupt.
        self.interrupt();
    }

    /// This runtime has no AskUserQuestion channel — no id is ever pending.
    fn answer_question(&self, _id: &str, _answers: &Value) -> ControlAck {
        ControlAck::NotPending
    }

    fn decide_permission(&self, id: &str, decision: PermissionDecision) -> ControlAck {
        if decision == PermissionDecision::Cancel {
            return ControlAck::NotPending;
        }
        // Removal IS the exactly-once claim (same discipline as the Claude
        // path's pending maps) — reused from stdio.rs rather than
        // reimplemented.
        let Some(entry) = claim_pending(&self.pending, id) else {
            return ControlAck::NotPending;
        };
        *entry.state.lock().unwrap() = ParkState::Decided(decision);
        entry.cv.notify_all();
        ControlAck::Applied
    }

    fn pending_permission_pattern(&self, id: &str) -> Option<String> {
        self.pending
            .lock()
            .unwrap()
            .get(id)
            .map(|e| e.pattern.clone())
    }

    fn pending_counts(&self) -> PendingCounts {
        PendingCounts {
            questions: 0,
            permissions: self.pending.lock().unwrap().len(),
        }
    }

    fn drain_pending(&self) -> (Vec<String>, Vec<String>) {
        let ids: Vec<String> = {
            let mut m = self.pending.lock().unwrap();
            m.drain().map(|(k, _)| k).collect()
        };
        (Vec::new(), ids)
    }
}

/// What one turn's tool calls need beyond the call itself: the sink they
/// publish through, and the session facts the gate and the step detail read.
struct TurnRun<'a> {
    app: &'a AppHandle,
    out: &'a SequencedSink,
    session_id: &'a str,
    cwd: &'a str,
    permission_mode: &'a str,
    runtime: &'a str,
}

impl FrancoisTurnHandle {
    /// FR-9/FR-10/FR-12: evaluate the gate; `Ask` parks. Returns the tool
    /// result string plus whether the call was denied (command-inspect FR-4:
    /// a denial never runs the tool, so it is captured as an error step even
    /// though this runtime never states a structured exit code) — or `None`
    /// when the turn was interrupted (or the sink stopped wanting it) while
    /// parked, the caller then abandons this call (FR-8: its `tool_calls` entry
    /// stays unanswered and `drop_unanswered_tool_calls` removes it before save).
    fn resolve_and_run(
        &self,
        run: &TurnRun,
        tool: FrancoisTool,
        input: &Value,
    ) -> Option<(String, bool)> {
        let rules = current_rules(run.app, run.session_id);
        match gate::evaluate(tool, input, run.cwd, run.permission_mode, &rules) {
            gate::GateDecision::Allow => Some((self.execute(tool, input, run.cwd), false)),
            gate::GateDecision::Deny(msg) => Some((msg, true)),
            gate::GateDecision::Ask => match self.park(run.out, run.cwd, tool, input) {
                Some(PermissionDecision::Allow) => {
                    Some((self.execute(tool, input, run.cwd), false))
                }
                Some(PermissionDecision::Deny) => Some((gate::DENY_MESSAGE.to_string(), true)),
                None | Some(PermissionDecision::Cancel) => None,
            },
        }
    }

    fn execute(&self, tool: FrancoisTool, input: &Value, cwd: &str) -> String {
        let resolved = resolved_path_for(tool, input, cwd);
        super::tools::execute(tool, resolved.as_deref(), Path::new(cwd), input)
    }

    /// The park itself: build the ask, park the pending entry, publish the
    /// pending card (the projection buffers and persists it, emits
    /// `permission.asked` and refreshes the parked status), then block on the
    /// ask's own `Condvar` until it is decided (claimed by `decide_permission`,
    /// which the application layer resolves) or `interrupted` is observed.
    ///
    /// The entry is parked BEFORE the card is published and no lock of this
    /// handle is held across the publication: a decision can arrive the moment
    /// the card is visible, and `decide_permission` holds the owner's dispatch
    /// lock while it reaches for `pending`.
    fn park(
        &self,
        out: &SequencedSink,
        cwd: &str,
        tool: FrancoisTool,
        input: &Value,
    ) -> Option<PermissionDecision> {
        let ask = crate::permissions::build_ask(tool.as_str(), input, cwd);
        let block_id = uuid();
        let entry = Arc::new(ParkedAsk {
            pattern: ask.pattern.clone(),
            state: Mutex::new(ParkState::Pending),
            cv: Condvar::new(),
        });
        self.pending
            .lock()
            .unwrap()
            .insert(block_id.clone(), entry.clone());

        if !out.send(RuntimeEvent::PermissionAsked {
            block_id: block_id.clone(),
            ask,
        }) {
            self.pending.lock().unwrap().remove(&block_id);
            return None;
        }

        let mut guard = entry.state.lock().unwrap();
        loop {
            if let ParkState::Decided(d) = &*guard {
                return Some(*d);
            }
            if self.interrupted.load(Ordering::SeqCst) {
                drop(guard);
                // Unclaimed: its card is cancelled with the turn, so the
                // ask no longer counts as pending.
                self.pending.lock().unwrap().remove(&block_id);
                return None;
            }
            // Bounded poll as a backstop against the classic
            // notify-before-wait race (interrupt fires between insert and
            // the first lock of `guard`) — `interrupted` is re-checked every
            // tick regardless of whether a notify was ever delivered.
            let (g, _timeout) = entry
                .cv
                .wait_timeout(guard, Duration::from_millis(100))
                .unwrap();
            guard = g;
        }
    }

    /// FR-9..FR-13/§7: run one accumulated tool call end to end — publish the
    /// tool block immediately (mirrors Claude's own block-before-gate
    /// ordering), gate it, execute or park, then settle the block. `None` when
    /// interrupted while parked, or when the sink stopped the turn.
    fn process_tool_call(&self, run: &TurnRun, call: &wire::ToolCall) -> Option<String> {
        let block_id = uuid();
        if let Some(err) = super::blocks::tool_call_error(call) {
            let live = run
                .out
                .send(normalize::tool_started(&block_id, &call.name, ""))
                && run.out.send(normalize::tool_completed(
                    &block_id, &call.name, "error", None,
                ));
            return live.then_some(err);
        }
        // tool_call_error already proved both of these succeed.
        let tool = FrancoisTool::from_str(&call.name).expect("checked by tool_call_error");
        let input = call
            .arguments
            .as_ref()
            .expect("checked by tool_call_error")
            .clone();

        // command-inspect FR-2: when the tool_use was first seen.
        let started_at = now_ms();
        let summary = tool_summary(tool.as_str(), &input, run.cwd);
        if !run
            .out
            .send(normalize::tool_started(&block_id, tool.as_str(), &summary))
        {
            return None;
        }
        match self.resolve_and_run(run, tool, &input) {
            Some((result, is_error)) => {
                let meta = tool_meta(tool.as_str(), &input, &result);
                // command-inspect FR-1/FR-9: this runtime executes the tool
                // itself and states neither a separate exit code nor split
                // stderr (`tools::execute` returns one combined string) —
                // both are `None` here, matching FR-4/FR-6's "absent when the
                // runtime cannot state it". `is_error` DOES come from this
                // call: a `GateDecision::Deny` (direct or parked) never runs
                // the tool at all, so command-inspect FR-4 must still mark it
                // a failed step even with no exit code to show.
                let detail = normalize::openai_step_detail(
                    &block_id,
                    tool.as_str(),
                    run.cwd,
                    run.runtime,
                    started_at,
                    now_ms(),
                    is_error,
                    &input,
                    &result,
                );
                run.out
                    .send(normalize::tool_completed(
                        &block_id,
                        tool.as_str(),
                        &meta,
                        Some(detail),
                    ))
                    .then_some(result)
            }
            None => {
                run.out.send(normalize::tool_completed(
                    &block_id,
                    tool.as_str(),
                    "cancelled",
                    None,
                ));
                None
            }
        }
    }
}

/// The path-shaped argument of a call, using the same key names `gate.rs`'s
/// own (private, unreachable from here) `path_arg` reads — both built on the
/// shared `permissions::path_key`. `Grep`/`Glob` default an omitted/empty
/// `path` to `cwd` itself (mirrors `gate::path_arg` exactly — `wire.rs`
/// declares `path` optional on those two, "Defaults to the session's working
/// directory."), so `resolved_path_for` below never comes back `None` for
/// them and `tools::execute` never falls through to its internal-error
/// string for a call the gate already approved.
fn path_arg_of<'a>(tool: FrancoisTool, input: &'a Value, cwd: &'a str) -> Option<&'a str> {
    let keys = crate::permissions::path_key(tool.as_str())?;
    let found = keys.iter().find_map(|k| {
        input
            .get(*k)
            .and_then(|v| v.as_str())
            .filter(|p| !p.is_empty())
    });
    found.or_else(|| matches!(tool, FrancoisTool::Grep | FrancoisTool::Glob).then_some(cwd))
}

/// FR-13: resolve a path tool's argument against `cwd`, already validated by
/// `gate::evaluate`'s own containment check — `None` for `Bash` (FR-13's one
/// exception) and for anything that fails to resolve (defensive; `tools::execute`
/// treats a missing resolved path as its own internal-error string, never a panic).
fn resolved_path_for(tool: FrancoisTool, input: &Value, cwd: &str) -> Option<PathBuf> {
    if tool == FrancoisTool::Bash {
        return None;
    }
    let raw = path_arg_of(tool, input, cwd)?;
    gate::resolve_in_cwd(Path::new(cwd), raw).ok()
}

/// FR-9: the rules `permission-guardrails` already resolves for this session,
/// reused as-is — no endpoint special case (an endpoint account's config dir
/// carries no mirrored `~/.claude`, so its global tier starts empty).
fn current_rules(app: &AppHandle, session_id: &str) -> Vec<PermissionRule> {
    let engine = app.state::<Engine>();
    match crate::permissions::tiers_for(&engine, session_id) {
        Some((local, global)) => crate::permissions::list_rules(&local, global.as_deref()),
        None => Vec::new(),
    }
}

// ---------- the round-trip loop ----------
//
// The loop's decisions live in `blocks.rs`; the events it publishes are built
// in `normalize.rs`.

enum LoopOutcome {
    Success,
    /// Interrupted, or the sink stopped wanting the turn (replaced or closed):
    /// either way nothing further runs, and the thread so far is kept.
    Interrupted,
    CapHit,
    ContextExceeded,
    StreamCut,
    Error(ErrorCode, String),
}

/// FR-3..FR-8/FR-16/FR-17/FR-19/FR-23/FR-25: the whole turn, on its own
/// thread. Loads the persisted thread, injects the fresh (never-persisted)
/// skill block, publishes the first-turn notice, then drives the Chat
/// Completions round-trip loop until the assistant stops, the loop is
/// interrupted, or one of FR-6/FR-7/§7's failure cases ends it. Every publish
/// is checked: a sink that no longer wants the turn ends it before any further
/// tool runs.
fn run_loop(
    app: AppHandle,
    handle: Arc<FrancoisTurnHandle>,
    out: SequencedSink,
    ctx: TurnContext,
    base_url: String,
    config_dir: String,
) {
    let TurnContext {
        session_id,
        text,
        cwd,
        model_id,
        permission_mode,
        account_id,
        response_mode,
        runtime,
        ..
    } = ctx;

    // FR-16/FR-17: resume anchor. FR-19: "first turn" = nothing persisted yet.
    let thread::LoadedThread {
        messages: loaded,
        degraded,
    } = thread::load_thread(&app, &session_id);
    if degraded && !out.send(RuntimeEvent::ResumeDegraded) {
        return;
    }
    let is_first_turn = loaded.is_empty();
    let mut messages = loaded;
    messages.push(thread::ThreadMessage {
        role: "user".into(),
        content: Some(text),
        tool_calls: None,
        tool_call_id: None,
    });

    // FR-23/FR-25: rebuilt fresh every turn, never persisted into `messages`.
    let skill_block = super::skills::build_skill_block(&app, &cwd);

    if is_first_turn && !out.send(normalize::first_turn_notice()) {
        return;
    }

    let run = TurnRun {
        app: &app,
        out: &out,
        session_id: &session_id,
        cwd: &cwd,
        permission_mode: &permission_mode,
        runtime: &runtime,
    };
    let ctx_limit = wire::context_tokens_for(&model_id);
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .build();

    let mut last_prompt_tokens: Option<u64> = None;
    let mut round: u32 = 0;
    let outcome = loop {
        round += 1;
        if super::blocks::round_trip_cap_hit(round) {
            break LoopOutcome::CapHit;
        }
        if handle.interrupted.load(Ordering::SeqCst) {
            break LoopOutcome::Interrupted;
        }
        if super::blocks::context_exceeded(last_prompt_tokens, ctx_limit) {
            break LoopOutcome::ContextExceeded;
        }

        let skill_text = if skill_block.is_available() {
            skill_block.text.as_str()
        } else {
            ""
        };
        let request_messages =
            super::blocks::build_request_messages(skill_text, response_mode, &messages);
        let body = wire::request_body(&model_id, &request_messages);
        // FR-3: read per request, never held in session state.
        let key = crate::account::read_key(&config_dir);
        let mut req = agent.post(&format!("{base_url}/chat/completions"));
        if let Some(k) = &key {
            req = req.set("Authorization", &format!("Bearer {k}"));
        }
        let response = match req.send_json(body) {
            Ok(r) => r,
            Err(e) => {
                let (code, msg) = wire::map_http_error(e);
                if code == ErrorCode::AccountNotAuthenticated {
                    crate::account::mark_auth_failed(&app, &account_id);
                }
                break LoopOutcome::Error(code, msg);
            }
        };

        let reader = std::io::BufReader::new(response.into_reader());
        let mut assistant_text = String::new();
        let mut text_block_id: Option<String> = None;
        let mut tool_calls: Vec<wire::ToolCall> = Vec::new();
        let mut got_terminal = false;
        let mut round_usage: Option<u64> = None;
        let mut sink_stopped = false;

        let io_result = wire::decode_sse(reader, |ev| match ev {
            wire::StreamEvent::TextDelta { text, offset } => {
                let block_id = text_block_id.get_or_insert_with(uuid).clone();
                assistant_text.push_str(&text);
                for event in normalize::text_chunk(&block_id, text, offset) {
                    if !out.send(event) {
                        sink_stopped = true;
                        return ControlFlow::Break(());
                    }
                }
                ControlFlow::Continue(())
            }
            wire::StreamEvent::Done { text } => {
                assistant_text = text;
                got_terminal = true;
                ControlFlow::Continue(())
            }
            wire::StreamEvent::ToolCalls(calls) => {
                tool_calls = calls;
                got_terminal = true;
                ControlFlow::Continue(())
            }
            wire::StreamEvent::Usage { prompt_tokens } => {
                round_usage = Some(prompt_tokens);
                ControlFlow::Continue(())
            }
            wire::StreamEvent::StreamDone => ControlFlow::Continue(()),
        });
        if sink_stopped {
            break LoopOutcome::Interrupted;
        }

        // §7: a stream cut mid-block — the partial text still closes, the
        // turn ends PROVIDER_REQUEST_FAILED, and (below) the thread file is
        // never written for this turn.
        if io_result.is_err() || !got_terminal {
            if let Some(block_id) = &text_block_id {
                if !out.send(RuntimeEvent::AssistantFinal {
                    block_id: block_id.clone(),
                    text: assistant_text.clone(),
                }) {
                    break LoopOutcome::Interrupted;
                }
            }
            break LoopOutcome::StreamCut;
        }

        if let Some(prompt_tokens) = round_usage {
            if !out.send(normalize::usage(prompt_tokens.min(ctx_limit))) {
                break LoopOutcome::Interrupted;
            }
            last_prompt_tokens = Some(prompt_tokens);
        }

        // finish_reason "stop" ends the turn; text ahead of a tool call in the
        // same response (FR-5) still gets its own finished block before the
        // tool_calls round begins.
        if let Some(event) = normalize::text_final(&text_block_id, &assistant_text) {
            if !out.send(event) {
                break LoopOutcome::Interrupted;
            }
        }
        if tool_calls.is_empty() {
            messages.push(thread::ThreadMessage {
                role: "assistant".into(),
                content: Some(assistant_text),
                tool_calls: None,
                tool_call_id: None,
            });
            break LoopOutcome::Success;
        }

        messages.push(thread::ThreadMessage {
            role: "assistant".into(),
            content: if assistant_text.is_empty() {
                None
            } else {
                Some(assistant_text)
            },
            tool_calls: Some(
                tool_calls
                    .iter()
                    .map(super::blocks::thread_tool_call)
                    .collect(),
            ),
            tool_call_id: None,
        });

        let mut interrupted_mid_round = false;
        for call in &tool_calls {
            match handle.process_tool_call(&run, call) {
                Some(result) => messages.push(thread::ThreadMessage {
                    role: "tool".into(),
                    content: Some(result),
                    tool_calls: None,
                    tool_call_id: Some(call.id.clone()),
                }),
                None => {
                    interrupted_mid_round = true;
                    break;
                }
            }
        }
        if interrupted_mid_round {
            break LoopOutcome::Interrupted;
        }
        // else: next round-trip.
    };

    // FR-8/§9: an interrupted/failed turn may leave a dangling tool_calls
    // entry — dropped before saving, never after a stream cut (§7).
    if !matches!(outcome, LoopOutcome::StreamCut) {
        let cleaned = thread::drop_unanswered_tool_calls(&messages);
        thread::save_thread(&app, &session_id, &cleaned);
    }

    let terminal = match outcome {
        LoopOutcome::Success | LoopOutcome::Interrupted => RuntimeEvent::TurnFinished,
        LoopOutcome::CapHit => normalize::failure(
            ErrorCode::ProviderRequestFailed,
            &format!(
                "this turn hit its {}-round-trip cap without finishing.",
                wire::MAX_ROUND_TRIPS
            ),
        ),
        LoopOutcome::ContextExceeded => normalize::failure(
            ErrorCode::ProviderContextExceeded,
            "this conversation is over the model's context window — start a new session to continue.",
        ),
        LoopOutcome::StreamCut => normalize::failure(
            ErrorCode::ProviderRequestFailed,
            "the connection was interrupted mid-response.",
        ),
        LoopOutcome::Error(code, msg) => normalize::failure(code, &msg),
    };
    out.send(terminal);
}

#[cfg(test)]
mod tests {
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
}
