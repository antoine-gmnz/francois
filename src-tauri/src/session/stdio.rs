//! stdio control-channel wiring: writing control lines and resolving parked asks.

//! turn execution: spawning the CLI and reading its NDJSON stream.

use crate::session::{
    decide_control_request_for, now_ms, uuid, ControlDecision, PendingPermission, PendingQuestion,
};

use crate::session::application::RuntimeEvent;
use crate::session::stream::StreamEnvironment;
use serde_json::Value;
use std::collections::HashMap;
use std::process::ChildStdin;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

// ---------- when the control channel closes (permission-guardrails FR-2) ----------
//
// Our stdin is the CLI's control channel AND its EOF signal: `--input-format
// stream-json` keeps the child alive until stdin closes, so something has to
// close it. It used to be the `result` line, on the assumption that nothing can
// be outstanding past a turn's result.
//
// That assumption is false for background subagents. A turn that dispatches one
// (`Agent` with `run_in_background`, the harness default) emits its `result` and
// keeps going — the subagent's own tool calls land AFTER it. And the CLI treats
// our EOF as `inputClosed`: every `can_use_tool` it raises from then on is
// thrown away at the source with `AbortError: Stream closed`, so no
// `control_request` ever reaches Francois, no approval card is ever shown, and
// the subagent gets a hard deny it did not ask for. Verified against the CLI:
// with stdin closed at the result, a background subagent's Bash comes back as
// `Tool permission request failed: AbortError: Stream closed`.
//
// So the result only closes the channel when nothing is outstanding (the common
// turn — no latency change). Otherwise a closer thread holds it open until the
// CLI's background tasks have drained, no ask is parked, and the stream has gone
// quiet — with a ceiling so a wedged task can never keep a child alive.
//
// Once the result is in and the channel is held, the CLI is SETTLED: its turn
// is over and it sits waiting on stdin while its background tasks run. That is a
// state the user owns, not a wedge — "start the stack and tell me if it looks
// good" parks exactly here, with a dev server that never exits. So a settled
// session reads as `idle`, the user's next message is written straight into the
// live child (`TurnHandle::send_live`), and the channel is never closed on a
// wall clock while a background task still runs. It used to be: a ten-minute
// silence ceiling closed stdin, the CLI then waited out its own ceiling and tore
// the stack down, and the reply the user had typed sat in Francois's queue the
// whole time behind a session that still read as `running`.
//
// A turn in flight after a result (one the user injected, or the follow-up the
// CLI runs itself when a background task reports) is NOT settled, and is held
// unconditionally — exactly like a turn before its first result, which no closer
// ever touches. Only the next `result` settles it again.

/// Quiet stream time required before the held-open channel closes. Covers the
/// gap between the last background task draining and the follow-up turn the CLI
/// runs to report it.
const POST_RESULT_QUIET_MS: u64 = 2_000;

/// How often the closer thread re-checks. Cheap: three uncontended locks.
const CLOSER_POLL_MS: u64 = 100;

/// What the closer thread should do on this tick.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ChannelClose {
    /// Close the stdin writer — the CLI has nothing left that could need it.
    Now,
    /// Keep it open; something is still outstanding.
    Hold,
}

/// FR-2: may the turn's `result` line close the control channel outright?
/// Only when the CLI has nothing left in flight — no background task that will
/// keep making tool calls, no ask already parked on a card.
pub fn result_closes_channel(bg_tasks: usize, parked: usize) -> bool {
    bg_tasks == 0 && parked == 0
}

/// The decision `close_or_hold_channel` makes at a `result` line. `held` ⇔ an
/// earlier result already held the channel open (the closer thread is armed).
/// A held channel is never closed at a later result: that result belongs to a
/// follow-up turn the CLI ran for one background task, and the CLI may still
/// owe another for a task that drained during it. Closing on the spot skipped
/// the quiet window, and every ask in that owed turn died on `Stream closed`
/// before it reached the transcript. The armed closer closes it instead.
pub fn result_may_close_now(bg_tasks: usize, parked: usize, held: bool) -> bool {
    !held && result_closes_channel(bg_tasks, parked)
}

/// FR-2: the held-open channel's close decision. Pure; unit-tested.
/// `settled` ⇔ the CLI's last turn has emitted its result and nothing has
/// started since (see the block comment above).
pub fn post_result_close(
    bg_tasks: usize,
    parked: usize,
    quiet_ms: u64,
    settled: bool,
) -> ChannelClose {
    if !settled {
        return ChannelClose::Hold; // a turn is in flight — the reader ends it
    }
    if bg_tasks > 0 || parked > 0 {
        return ChannelClose::Hold;
    }
    if quiet_ms < POST_RESULT_QUIET_MS {
        return ChannelClose::Hold; // a late ask may still be on its way
    }
    ChannelClose::Now
}

/// Apply the close policy at the turn's `result` line: close the channel now, or
/// arm the closer thread that will. `armed` makes the arming once-only — a turn
/// that emits several `result` lines (the CLI runs a follow-up turn to report a
/// finished background task) must not spawn a closer per result.
pub fn close_or_hold_channel(
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    pending_questions: &Arc<Mutex<HashMap<String, PendingQuestion>>>,
    pending_permissions: &Arc<Mutex<HashMap<String, PendingPermission>>>,
    bg_tasks: &Arc<AtomicUsize>,
    last_line_at: &Arc<AtomicU64>,
    settled: &Arc<AtomicBool>,
    armed: &mut bool,
) {
    let parked = parked_count(pending_questions, pending_permissions);
    if result_may_close_now(bg_tasks.load(Ordering::Relaxed), parked, *armed) {
        *stdin.lock().unwrap() = None;
        return;
    }
    if *armed {
        return; // the closer thread owns the close from here (quiet window)
    }
    *armed = true;
    let stdin = stdin.clone();
    let pending_questions = pending_questions.clone();
    let pending_permissions = pending_permissions.clone();
    let bg_tasks = bg_tasks.clone();
    let last_line_at = last_line_at.clone();
    let settled = settled.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(CLOSER_POLL_MS));
        if stdin.lock().unwrap().is_none() {
            return; // the reader's own teardown got there first
        }
        let decision = post_result_close(
            bg_tasks.load(Ordering::Relaxed),
            parked_count(&pending_questions, &pending_permissions),
            now_ms().saturating_sub(last_line_at.load(Ordering::Relaxed)),
            settled.load(Ordering::SeqCst),
        );
        if decision == ChannelClose::Now {
            *stdin.lock().unwrap() = None;
            return;
        }
    });
}

/// How many asks are parked on a card right now, across both maps. Never taken
/// while holding Engine.sessions (the file-wide lock rule).
fn parked_count(
    pending_questions: &Arc<Mutex<HashMap<String, PendingQuestion>>>,
    pending_permissions: &Arc<Mutex<HashMap<String, PendingPermission>>>,
) -> usize {
    pending_questions.lock().unwrap().len() + pending_permissions.lock().unwrap().len()
}

/// Serialize + write one NDJSON control line to the turn's stdin. Every stdin
/// write goes through the handle's own mutex (reader-thread denies vs.
/// command-thread answers) and is NEVER made while holding Engine.sessions.
/// false ⇔ the pipe is gone (turn over / child dead).
pub fn write_control_line(stdin: &Arc<Mutex<Option<ChildStdin>>>, payload: &Value) -> bool {
    use std::io::Write as _;
    let mut line = payload.to_string();
    line.push('\n');
    let mut guard = stdin.lock().unwrap();
    match guard.as_mut() {
        Some(w) => w.write_all(line.as_bytes()).and_then(|_| w.flush()).is_ok(),
        None => false,
    }
}

/// Apply a `control_request` line (session-questions FR-6..FR-9): park an
/// AskUserQuestion as a pending entry + question block + question.asked event, or
/// answer everything else on the spot.
pub fn handle_control_request(
    env: &dyn StreamEnvironment,
    session_id: &str,
    v: &Value,
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    pending: &Arc<Mutex<HashMap<String, PendingQuestion>>>,
    pending_perms: &Arc<Mutex<HashMap<String, PendingPermission>>>,
) {
    let settings = env.settings(session_id);
    match decide_control_request_for(v, settings.allow_git, settings.orchestrator) {
        ControlDecision::Permission {
            request_id,
            tool_name,
            input,
            reason,
        } => {
            let mut ask = crate::permissions::build_ask(&tool_name, &input, &settings.cwd);
            reason.apply_to(&mut ask);
            let block_id = uuid();
            pending_perms.lock().unwrap().insert(
                block_id.clone(),
                PendingPermission {
                    request_id,
                    input,
                    pattern: ask.pattern.clone(),
                },
            );
            env.publish(RuntimeEvent::PermissionAsked {
                block_id: block_id.clone(),
                ask,
            });
            publish_workflow_ask(env, v, block_id, "permission", Some(tool_name));
        }
        ControlDecision::Respond(payload) => {
            let _ = write_control_line(stdin, &payload);
        }
        ControlDecision::Ask {
            request_id,
            input,
            questions,
        } => {
            let block_id = uuid();
            pending
                .lock()
                .unwrap()
                .insert(block_id.clone(), PendingQuestion { request_id, input });
            env.publish(RuntimeEvent::QuestionAsked {
                block_id: block_id.clone(),
                questions,
                blocking: None,
            });
            publish_workflow_ask(env, v, block_id, "question", None);
        }
    }
}

fn publish_workflow_ask(
    env: &dyn StreamEnvironment,
    value: &Value,
    block_id: String,
    kind: &str,
    tool_name: Option<String>,
) {
    let field = |keys: &[&str]| {
        [
            value.get("request"),
            Some(value),
            value.get("request").and_then(|r| r.get("input")),
        ]
        .into_iter()
        .flatten()
        .find_map(|object| {
            keys.iter()
                .find_map(|key| object.get(*key).and_then(Value::as_str).map(String::from))
        })
    };
    env.publish(RuntimeEvent::WorkflowAsk {
        block_id,
        kind: kind.into(),
        tool_name,
        parent_tool_use_id: field(&["parent_tool_use_id", "parentToolUseId"]),
        agent_id: field(&["agent_id", "agentId"]),
    });
}

// session-questions FR-11/FR-13: flip a question block to its resolved state,
// persist it, and emit exactly one question.resolved. Callers must have CLAIMED
// the pending entry first (removed it from the turn's map) — that removal is
// what makes resolution exactly-once.

/// permission-guardrails FR-8/FR-10: CLAIM a parked ask. The `HashMap::remove`
/// under the map's own mutex IS the exactly-once guarantee — whoever removes the
/// entry owns the resolution, and every other path (a concurrent decide, a
/// `control_cancel_request`, the turn-end drain, `kill_all`) then finds nothing.
/// Extracted so that discipline is unit-testable without an `AppHandle`.
pub fn claim_pending<T>(pending: &Arc<Mutex<HashMap<String, T>>>, block_id: &str) -> Option<T> {
    pending.lock().unwrap().remove(block_id)
}

// permission-guardrails FR-8/FR-10: flip a permission block to its resolved
// state, persist it, and emit exactly one permission.resolved. Callers must have
// CLAIMED the pending entry first (removed it from the turn's map) — that
// removal is what makes resolution exactly-once.

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::*;
    use crate::session::*;
    use serde_json::json;

    #[test]
    fn result_closes_the_channel_only_when_nothing_is_outstanding() {
        // The ordinary turn: nothing in flight, so the result closes stdin
        // exactly as it always did — no added latency on the common path.
        assert!(result_closes_channel(0, 0));
        // THE BUG: a turn that dispatched a background subagent emits its result
        // while that subagent is still making tool calls. Closing here is what
        // made the CLI throw `AbortError: Stream closed` at every `can_use_tool`
        // it raised afterwards — no control_request, no card, a silent deny.
        assert!(!result_closes_channel(1, 0));
        // An ask already parked on a card must never have its channel pulled.
        assert!(!result_closes_channel(0, 1));
        assert!(!result_closes_channel(2, 3));
    }

    #[test]
    fn a_follow_up_result_never_closes_a_held_channel_on_the_spot() {
        // Regression (long sessions, many background subagents): A and B run in
        // the background; A reports, the CLI runs a follow-up turn, and B drains
        // during it. That follow-up's `result` saw `bg == 0 && parked == 0` and
        // closed stdin immediately — skipping the quiet window — while the CLI
        // still owed a turn for B. Every ask raised in it (an AskUserQuestion,
        // a permission) died on `AbortError: Stream closed`, never reached the
        // transcript, and the session went idle with its question lost.
        // Once held, only the closer thread (quiet window) may close.
        assert!(result_may_close_now(0, 0, false));
        assert!(!result_may_close_now(0, 0, true));
        assert!(!result_may_close_now(1, 0, false));
        assert!(!result_may_close_now(0, 1, false));
    }

    #[test]
    fn held_channel_closes_once_background_tasks_drain_and_the_stream_goes_quiet() {
        let quiet = POST_RESULT_QUIET_MS;
        // A running background task holds the channel however quiet it has gone —
        // it may raise a permission ask at any moment.
        assert_eq!(post_result_close(1, 0, quiet, true), ChannelClose::Hold);
        assert_eq!(
            post_result_close(1, 0, quiet * 10, true),
            ChannelClose::Hold
        );
        // So does a parked card: the user is still deciding.
        assert_eq!(
            post_result_close(0, 1, quiet * 10, true),
            ChannelClose::Hold
        );
        // Drained but not yet quiet — a late ask may still be in flight.
        assert_eq!(post_result_close(0, 0, quiet - 1, true), ChannelClose::Hold);
        // Drained AND quiet: the CLI has nothing left, close so it can exit.
        assert_eq!(post_result_close(0, 0, quiet, true), ChannelClose::Now);
    }

    #[test]
    fn a_working_background_subagent_is_never_closed_on_the_wall_clock() {
        // Regression, 2026-08-04: a `/build` turn dispatched two implementers and
        // emitted its result when the first drained, while the second still had
        // ~12 minutes of work left. A wall-clock ceiling fired mid-flight and
        // pulled the channel out from under a perfectly healthy subagent — every
        // `can_use_tool` it raised afterwards died with `AbortError: Stream closed`.
        assert_eq!(post_result_close(1, 0, 200, true), ChannelClose::Hold);
        assert_eq!(post_result_close(1, 0, 0, true), ChannelClose::Hold);
    }

    #[test]
    fn a_settled_session_keeps_a_long_lived_background_task_alive() {
        // "Start the stack and tell me if it looks good": the dev server is a
        // background Bash that never exits, and the user may take an hour to
        // look. The old ten-minute silence ceiling closed stdin under it, the
        // CLI then tore the stack down — and the reply waited in the queue the
        // whole time. A settled session with a live task is the user's to end.
        let an_hour = 3_600_000;
        assert_eq!(post_result_close(1, 0, an_hour, true), ChannelClose::Hold);
    }

    #[test]
    fn a_turn_in_flight_after_a_result_is_never_closed() {
        // An injected reply (or the CLI's own follow-up turn) may run one long
        // tool call with nothing on the stream and no background task left —
        // the 2s quiet window must not read that as "drained" and cut stdin
        // mid-turn. Only the next result settles it again.
        assert_eq!(post_result_close(0, 0, 60_000, false), ChannelClose::Hold);
        assert_eq!(
            post_result_close(0, 0, 3_600_000, false),
            ChannelClose::Hold
        );
    }

    #[test]
    fn the_follow_up_turns_init_resumes_a_settled_turn() {
        use crate::session::stream::resumes_settled_turn;
        // Regression: after the last background task drained, the CLI's follow-up
        // turn emits `init`, then nothing until the API answers. Left settled, the
        // closer cut stdin in that gap and the turn's asks died on `Stream closed`.
        assert!(resumes_settled_turn(
            &json!({ "type": "system", "subtype": "init" })
        ));
        for line in ["stream_event", "assistant", "control_request"] {
            assert!(resumes_settled_turn(&json!({ "type": line })));
        }
        // These arrive while the CLI idles and must not read as new work.
        for subtype in ["background_tasks_changed", "task_notification", "status"] {
            assert!(!resumes_settled_turn(
                &json!({ "type": "system", "subtype": subtype })
            ));
        }
        assert!(!resumes_settled_turn(&json!({ "type": "result" })));
    }

    #[test]
    fn question_block_lifecycle_pending_answered() {
        // FR-6/FR-15: pending block streams; resolution updates IN PLACE; the
        // answers key exists only once answered.
        let mut s = test_session();
        let qs = json!([{ "question": "Q", "header": "H", "options": [], "multiSelect": false }]);
        s.buf_question("q1", qs.clone());
        let pending = classify_block(&s.block_buffer[0]);
        assert_eq!(
            pending,
            json!({ "kind": "question", "blockId": "q1", "isStreaming": true,
                "questions": qs, "state": "pending" })
        );

        let answers = json!({ "Q": "A" });
        let resolved = s
            .buf_question_resolve("q1", "answered", Some(&answers))
            .expect("resolve");
        assert_eq!(s.block_buffer.len(), 1); // upsert, not append
        assert!(!resolved.streaming);
        let done = classify_block(&s.block_buffer[0]);
        assert_eq!(
            done,
            json!({ "kind": "question", "blockId": "q1", "isStreaming": false,
                "questions": qs, "state": "answered", "answers": { "Q": "A" } })
        );
        // unknown blockId resolves nothing (FR-13 exactly-once claims handle the rest)
        assert!(s.buf_question_resolve("nope", "cancelled", None).is_none());
    }

    #[test]
    fn permission_block_buffers_pending_then_resolves_in_place() {
        // FR-2/FR-8: isStreaming ⇔ pending (FR-25); `rule` present iff written.
        let mut s = perm_session();
        let ask = serde_json::to_value(crate::permissions::build_ask(
            "Bash",
            &json!({ "command": "npm test" }),
            "/repo",
        ))
        .unwrap();
        s.buf_permission("p1", ask);
        let pending = classify_block(&s.block_buffer[0]);
        assert_eq!(pending["kind"], "permission");
        assert_eq!(pending["state"], "pending");
        assert_eq!(pending["isStreaming"], true);
        assert_eq!(pending["ask"]["patternLabel"], "npm test (any arguments)");
        assert!(pending.get("rule").is_none());

        let rule = serde_json::to_value(sample_rule()).unwrap();
        let updated = s
            .buf_permission_resolve("p1", "allowed", Some(&rule))
            .expect("resolves");
        let done = classify_block(&updated);
        assert_eq!(done["state"], "allowed");
        assert_eq!(done["isStreaming"], false);
        assert_eq!(done["rule"]["pattern"], "Bash(npm test:*)");
        assert_eq!(s.block_buffer.len(), 1, "resolved in place, never appended");

        // An unknown blockId resolves nothing (the exactly-once claim lives in the
        // pending map, not here).
        assert!(s.buf_permission_resolve("nope", "denied", None).is_none());
    }
}
