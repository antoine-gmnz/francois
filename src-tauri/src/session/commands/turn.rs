//! turn-shaped commands: send (+ queueing/intercept), compact, clear.

use crate::ipc::ErrorCode;
use crate::ipc::{err, ok, IpcResult};
use crate::session::*;
use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, State};

#[derive(Serialize)]
pub struct SendOutput {
    queued: bool,
    #[serde(rename = "queuePosition", skip_serializing_if = "Option::is_none")]
    queue_position: Option<usize>,
}

/// Where a send originated — controls the interactive-commands intercept branch.
#[derive(Clone, Copy, PartialEq)]
pub enum SendSource {
    /// Typed input (francois:session:send): slash commands in the intercept set
    /// are answered locally (interactive-commands FR-2).
    Typed,
    /// francois:skills:run: custom skills pass through byte-for-byte
    /// (interactive-commands §2 non-goal) — never intercepted, always a real turn.
    Skill,
    /// jira-tickets FR-18: a ticket session's brief, sent as its first turn by
    /// `jira_start`. Raw like `Skill` (a user-edited brief starting with `/` is
    /// never taken for a command) but, unlike `Skill`, it asks no capability of
    /// the runtime — every runtime (Claude Code, Codex, Grok, endpoint) gets it.
    Brief,
}

/// The intercept decision for a send (interactive-commands FR-1/2), honoring the
/// skills passthrough. Pure; unit-tested.
pub fn send_intercept(text: &str, source: SendSource) -> Option<(String, Option<String>)> {
    match source {
        SendSource::Typed => intercepted_command(text),
        SendSource::Skill | SendSource::Brief => None,
    }
}

/// Shared send logic (used by session_send and skills_run): queue if a turn is
/// running, else start a new turn. Assumes `text` is already non-empty.
pub fn do_send(
    app: &AppHandle,
    session_id: &str,
    text: String,
    block_id: String,
    source: SendSource,
) -> IpcResult<SendOutput> {
    let engine = app.state::<Engine>();
    if let Err(e) = engine.ensure_available(session_id) {
        return e.into();
    }
    if engine
        .unsupported_runtime_records
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .contains_key(session_id)
    {
        return err(
            ErrorCode::RuntimeUnsupported,
            "unsupported runtime record retained for recovery",
        );
    }
    if source == SendSource::Typed
        && text.trim() == "/compact"
        && adapter::session_adapter(&engine, session_id).is_some_and(|a| a.compacts_as_turn())
    {
        return match session_compact(app.clone(), engine, session_id.into()) {
            crate::ipc::IpcResult::Ok { .. } => ok(SendOutput {
                queued: false,
                queue_position: None,
            }),
            crate::ipc::IpcResult::Err { error, .. } => error.into(),
        };
    }
    if let Some((command, _)) = send_intercept(&text, source) {
        let key = match command.as_str() {
            "compact" => "compaction",
            "model" => "modelSwitching",
            _ => "interactiveCommands",
        };
        if let Err((code, msg)) = engine.require_capability(session_id, key) {
            return err(code, msg);
        }
    }
    if source == SendSource::Skill {
        if let Err((code, msg)) = engine.require_capability(session_id, "skills") {
            return err(code, msg);
        }
    }
    let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
    let Some(s) = map.get_mut(session_id) else {
        return err(ErrorCode::SessionNotFound, "no such session");
    };
    if let Err((code, msg)) = s.validate_attachment_submission(&text) {
        return err(code, msg);
    }
    if status::is_terminal(&s.status) {
        return err(
            ErrorCode::SessionNotRunning,
            "session has ended; create a new one",
        );
    }
    // interactive-commands FR-1/2: an intercepted slash command never enqueues, never
    // changes SessionStatus, and works identically whether running or idle. It sits
    // BEFORE the running→enqueue branch so it bypasses the FIFO queue.
    if let Some((command, arg)) = send_intercept(&text, source) {
        // FR-4: user echo first — buffer + persist the user block, then message.user
        // with the request's blockId, then the per-command flow.
        s.buf_user(&block_id, text.clone());
        s.last_activity_at = now_ms();
        let user_block = s.block_buffer.last().cloned();
        drop(map);
        if let Some(b) = &user_block {
            append_transcript(app, session_id, b);
        }
        emit(
            app,
            SessionEvent::MessageUser {
                session_id: session_id.into(),
                block_id,
                text,
            },
        );
        run_intercepted_command(app, session_id, &command, arg.as_deref());
        return ok(SendOutput {
            queued: false,
            queue_position: None,
        }); // FR-3
    }
    // A turn is in flight — INCLUDING one parked on an approval or a question,
    // whose child is alive and will read this message once it is unparked. Enqueue.
    if status::is_busy(&s.status) {
        if s.queue.len() >= QUEUE_CAP {
            return err(ErrorCode::InvalidInput, "send queue is full (20 pending)");
        }
        s.queue.push_back((block_id, text));
        let pos = s.queue.len();
        return ok(SendOutput {
            queued: true,
            queue_position: Some(pos),
        });
    }
    // idle, but the last turn's CLI is still alive — settled on its result,
    // held open for background tasks (the dev server it started, a subagent).
    // Answer it in place: a fresh spawn would tear that process tree down, and
    // queueing would wait on it forever. Only when the turn would run as
    // configured now — a model/permission/effort change since it spawned
    // needs a fresh child to take effect.
    let live = s
        .current
        .clone()
        .filter(|_| s.status == status::IDLE && live_turn_matches(s));
    if let Some(control) = live {
        drop(map);
        if deliver_live(app, session_id, &block_id, &text, &control) {
            return ok(SendOutput {
                queued: false,
                queue_position: None,
            });
        }
        map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
    }
    let Some(s) = map.get_mut(session_id) else {
        return err(ErrorCode::SessionNotFound, "no such session");
    };
    if status::is_busy(&s.status) || status::is_terminal(&s.status) {
        // The session moved while the lock was released (the CLI resumed on
        // its own) — the message waits for it like any other.
        if s.queue.len() >= QUEUE_CAP {
            return err(ErrorCode::InvalidInput, "send queue is full (20 pending)");
        }
        s.queue.push_back((block_id, text));
        let pos = s.queue.len();
        return ok(SendOutput {
            queued: true,
            queue_position: Some(pos),
        });
    }
    // idle → start a turn. `starting` until the stream's system/init arrives, so
    // the card can say "spawning" instead of claiming work that has not begun.
    s.status = status::STARTING.into();
    s.last_activity_at = now_ms();
    drop(map);
    emit(
        app,
        SessionEvent::Status {
            session_id: session_id.into(),
            status: status::STARTING.into(),
        },
    );
    begin_turn(app, session_id, block_id, text, TurnMode::Normal);
    ok(SendOutput {
        queued: false,
        queue_position: None,
    })
}

#[tauri::command(async)]
pub fn session_send(
    app: AppHandle,
    session_id: String,
    text: String,
    block_id: Option<String>,
) -> IpcResult<SendOutput> {
    if let Err(e) = app.state::<Engine>().ensure_available(&session_id) {
        return e.into();
    }

    if text.trim().is_empty() {
        return err(ErrorCode::InvalidInput, "message is empty");
    }
    // The client generates the blockId so its optimistic block matches the
    // eventual message.user event (conversation-view FR-15/FR-21).
    do_send(
        &app,
        &session_id,
        text,
        block_id.unwrap_or_else(uuid),
        SendSource::Typed,
    )
}

#[derive(Serialize)]
pub struct UnqueueOutput {
    removed: bool,
}

/// transcript-perf FR-19: remove the queued prompt whose blockId matches from
/// `Session.queue`. Never touches `current`/status and mutates nothing but the
/// queue — a lost race (already drained, or never queued) is not an error,
/// just `removed: false`. Pure map mutation, split out like `apply_clear` so
/// the command wrapper below is a one-line lock + call.
pub fn apply_unqueue(
    map: &mut HashMap<String, Session>,
    session_id: &str,
    block_id: &str,
) -> Option<bool> {
    let s = map.get_mut(session_id)?;
    let before = s.queue.len();
    s.queue.retain(|(id, _)| id != block_id);
    Some(s.queue.len() < before)
}

/// francois:session:unqueue — retract a prompt parked in the FIFO queue before
/// the running turn drains it (transcript-perf FR-19). Emits no event: the
/// caller (conversation-view) removes the pending row itself on `removed:
/// true`, and lets the eventual `message.user` clear it on `removed: false`.
///
/// pi-turn-controls FR-5: for a Pi session, the legacy `Session.queue` FIFO is
/// not what holds a pending intent at all — the admissions ledger does, keyed
/// by `clientMessageId` (a still-pending Pi intent has no transcript block to
/// carry a `blockId` yet). `block_id` is read as that id for a Pi session
/// only. Once Pi has accepted it (ledger state `queued`), individual removal
/// answers `RUNTIME_UNSUPPORTED` — `session_clear_queue` is the only way to
/// cancel it (never clear-and-re-enqueue, which could duplicate consumed work).
#[tauri::command(async)]
pub fn session_unqueue(
    _app: AppHandle,
    engine: State<'_, Engine>,
    session_id: String,
    block_id: String,
) -> IpcResult<UnqueueOutput> {
    if let Err(e) = engine.ensure_available(&session_id) {
        return e.into();
    }

    let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
    match apply_unqueue(&mut map, &session_id, &block_id) {
        Some(removed) => ok(UnqueueOutput { removed }),
        None => err(ErrorCode::SessionNotFound, "no such session"),
    }
}

#[tauri::command(async)]
pub fn session_compact(
    app: AppHandle,
    engine: State<'_, Engine>,
    session_id: String,
) -> IpcResult<Option<()>> {
    if let Err(e) = engine.ensure_available(&session_id) {
        return e.into();
    }

    if let Err((code, msg)) = engine.require_capability(&session_id, "compaction") {
        return err(code, msg);
    }
    if adapter::session_adapter(&engine, &session_id).is_some_and(|a| a.compacts_as_turn()) {
        let readiness = engine.with_session_mut(&session_id, |s| {
            if status::is_busy(&s.status) {
                return Err((
                    ErrorCode::SessionAlreadyRunning,
                    "A turn is already running",
                ));
            }
            if status::is_terminal(&s.status) {
                return Err((ErrorCode::SessionNotRunning, "Session has ended"));
            }
            if s.claude_session_id.is_none() {
                return Err((
                    ErrorCode::InvalidInput,
                    "Send a first message before compacting this Codex session",
                ));
            }
            s.status = status::STARTING.into();
            Ok(())
        });
        match readiness {
            Some(Ok(())) => {}
            Some(Err((code, message))) => return err(code, message),
            None => return err(ErrorCode::SessionNotFound, "no such session"),
        }
        emit(
            &app,
            SessionEvent::Status {
                session_id: session_id.clone(),
                status: status::STARTING.into(),
            },
        );
        begin_turn(
            &app,
            &session_id,
            uuid(),
            "/compact".into(),
            TurnMode::Compact,
        );
        return ok(None);
    }
    // pi-turn-controls FR-8: a Pi session's compaction goes through its OWN
    // runtime connection — never `run_compact` — and never falls through to
    // the claude-shaped path below.
    // Snapshot cwd/model/resume/effort; enforce status.
    let (
        cwd,
        model_id,
        resume,
        effort,
        advisor_model,
        permission_mode,
        runtime,
        worktree_distro,
        account_id,
        system_prompt,
        extra_args,
        turn_response_mode,
        session_env,
        hameau_declarations,
    ) = {
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let Some(s) = map.get_mut(&session_id) else {
            return err(ErrorCode::SessionNotFound, "no such session");
        };
        if status::is_terminal(&s.status) {
            return err(ErrorCode::SessionNotRunning, "session has ended");
        }
        if status::is_busy(&s.status) {
            return err(
                ErrorCode::SessionAlreadyRunning,
                "a turn is already running",
            );
        }
        // /compact is a synchronous side-spawn with its stdin closed immediately
        // (it can never park on an ask), so it goes straight to `running` — there
        // is no init to wait on and no `starting` window worth showing.
        s.status = status::RUNNING.into();
        (
            s.cwd.clone(),
            s.model_id.clone(),
            s.claude_session_id.clone(),
            s.effort.clone(),
            s.advisor_model.clone(),
            s.permission_mode.clone(),
            s.runtime.clone(),
            s.worktree_distro.clone(),
            s.account_id.clone(),
            // session-profiles FR-13: /compact is a claude spawn on behalf of
            // this session like any other turn — both ride along.
            s.system_prompt.clone(),
            s.extra_args.clone(),
            // response-mode FR-7: EVERY claude invocation carries the directive,
            // and /compact is a claude spawn on behalf of this session like any
            // other turn — it rides along with the two above.
            s.response_mode,
            // session-env FR-8: /compact is a session child like any turn.
            s.session_env.clone(),
            // session-env FR-13: and its Hameau declarations, derived now.
            s.hameau_declarations(),
        )
    };
    // orchestrator FR-3: /compact is a claude spawn too — same mode, tool
    // denials and scope as the turns, so it never runs with the user's defaultMode.
    let mut extra_args = extra_args;
    extra_args.extend(crate::session::commands::turn_args_for(
        &app,
        &engine,
        &session_id,
    ));
    // multi-account FR-21: a /compact turn is a claude spawn on behalf of the
    // session, so it runs under the session's account like any other.
    let account_config_dir = crate::account::config_dir_of(&app, &account_id);

    // multi-account FR-22: same guard as begin_turn — an account whose
    // `.claude.json` has vanished has no credentials, so a /compact spawn
    // would hang on an interactive login prompt no one can answer. Fail the
    // compact instead of spawning.
    if let Some(dir) = account_config_dir.as_deref() {
        if !crate::account::identity_file_exists(dir) {
            crate::account::mark_auth_failed(&app, &account_id);
            fail_session(
                &app,
                &session_id,
                ErrorCode::AccountNotAuthenticated,
                "this session's account is not signed in — use Re-login in the Accounts modal",
            );
            return ok(None);
        }
    }

    emit(
        &app,
        SessionEvent::Status {
            session_id: session_id.clone(),
            status: status::RUNNING.into(),
        },
    );

    // Run a synchronous compaction turn ("/compact"), reading only its final
    // usage — FR-28. No transcript events are surfaced.
    let limit = context_limit(&model_id);
    let used = run_compact(
        &cwd,
        &model_id,
        resume.as_deref(),
        effort.as_deref(),
        advisor_model.as_deref(),
        &permission_mode,
        &runtime,
        worktree_distro.as_deref(),
        account_config_dir.as_deref(),
        system_prompt.as_deref(),
        &extra_args,
        turn_response_mode,
        &session_env,
        &hameau_declarations,
        // cli-companion FR-10: /compact is a turn child of this session.
        &crate::caller_identity::session_vars(&session_id),
        limit,
    );
    {
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(s) = map.get_mut(&session_id) {
            if let Some(u) = used {
                s.context_used_tokens = u;
            }
            s.context.note_turn_ended(); // token-viewer FR-4: /compact rewrote the thread
            s.status = status::IDLE.into();
        }
    }
    // usage-bar FR-13: a /compact turn ended too — multi-account FR-29 scopes it
    // to that session's account.
    crate::usage::note_turn_ended(&app, &account_id);
    if let Some(u) = used {
        emit(
            &app,
            SessionEvent::ContextUsage {
                session_id: session_id.clone(),
                used_tokens: u,
                limit_tokens: limit,
            },
        );
    }
    emit(
        &app,
        SessionEvent::Status {
            session_id: session_id.clone(),
            status: status::IDLE.into(),
        },
    );
    // orchestrator FR-14: a /compact turn leaving `busy` settles a child too.
    crate::session::orchestrator_pump::on_child_progress(&app, &session_id);
    ok(None)
}

/// Outcome of the /clear full-reset mutation, applied under the sessions lock.
pub enum ClearOutcome {
    NotFound,
    Running,
    /// Reset succeeded; carries `context_limit_tokens` for the follow-up usage event.
    Cleared {
        limit: u64,
    },
}

/// /clear FULL RESET, applied under `engine.sessions`: wipe the transcript buffer,
/// drop the resume anchor (fresh Claude context next turn), and zero the context
/// counter. Refuses while a turn is running so it never races the resume anchor.
pub fn apply_clear(map: &mut HashMap<String, Session>, session_id: &str) -> ClearOutcome {
    let Some(s) = map.get_mut(session_id) else {
        return ClearOutcome::NotFound;
    };
    // Any in-flight turn blocks a reset, parked ones included — the resume anchor
    // must not move under a live child.
    if status::is_busy(&s.status) {
        return ClearOutcome::Running;
    }
    s.block_buffer.clear();
    // plan-view: a new thread starts a new task list (the CLI's ids restart too).
    s.plan = None;
    s.claude_session_id = None;
    // response-mode FR-10: the thread anchor is gone, so nothing has been told
    // to the thread the next turn will start — the directive is re-sent there.
    s.response_mode_sent = None;
    s.context_used_tokens = 0;
    // audit C2: the cost is the THREAD's running total, and the thread is gone
    // — reset it with the anchor so the new thread's figure is not pinned
    // under the old one by the projection's max guard.
    if let Some(metrics) = s.metrics.as_mut() {
        metrics.cost_usd = None;
        metrics.cost_basis = "unknown".into();
        metrics.by_model.clear(); // the per-model split is the same thread total
    }
    s.last_activity_at = now_ms();
    ClearOutcome::Cleared {
        limit: s.context_limit_tokens,
    }
}

#[tauri::command(async)]
pub fn session_clear(
    app: AppHandle,
    engine: State<'_, Engine>,
    session_id: String,
) -> IpcResult<Option<()>> {
    if let Err(e) = engine.ensure_available(&session_id) {
        return e.into();
    }

    // Mutate under the lock, then release it before any fs / persist / emit work.
    let limit = {
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        match apply_clear(&mut map, &session_id) {
            ClearOutcome::NotFound => return err(ErrorCode::SessionNotFound, "no such session"),
            ClearOutcome::Running => {
                return err(
                    ErrorCode::SessionAlreadyRunning,
                    "finish or interrupt the current turn before clearing",
                )
            }
            ClearOutcome::Cleared { limit } => limit,
        }
    };
    clear_transcript(&app, &session_id);
    persist(&app, &engine); // claude_session_id changed → must survive restart
    emit(
        &app,
        SessionEvent::Cleared {
            session_id: session_id.clone(),
        },
    );
    // Reset the context/usage UI to empty.
    emit(
        &app,
        SessionEvent::ContextUsage {
            session_id,
            used_tokens: 0,
            limit_tokens: limit,
        },
    );
    ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::*;

    /// jira-tickets FR-18: a brief is sent raw — even one an edit left starting
    /// with a slash command is the session's first message, never a command.
    #[test]
    fn a_brief_is_never_intercepted() {
        assert!(send_intercept("/model opus", SendSource::Typed).is_some());
        assert_eq!(send_intercept("/model opus", SendSource::Brief), None);
        assert_eq!(send_intercept("/compact", SendSource::Brief), None);
    }

    #[test]
    fn clear_full_reset_on_idle_session() {
        // /clear FULL RESET: transcript buffer emptied, resume anchor dropped,
        // context counter zeroed.
        let mut s = test_session();
        s.status = "idle".into();
        s.claude_session_id = Some("abc-resume".into());
        s.context_used_tokens = 42_000;
        s.buf_user("b1", "hello".into());
        s.buf_assistant("b2", "hi".into());
        assert_eq!(s.block_buffer.len(), 2);

        let engine = test_engine_with(s);
        let outcome = {
            let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
            apply_clear(&mut map, "s1")
        };
        assert!(matches!(outcome, ClearOutcome::Cleared { limit: 200_000 }));

        let map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let s = map.get("s1").unwrap();
        assert!(s.block_buffer.is_empty());
        assert_eq!(s.claude_session_id, None);
        assert_eq!(s.context_used_tokens, 0);
    }

    /// audit C2: the reported cost is the THREAD's total, and /clear starts a
    /// new thread — so the cost resets with the anchor and the context counter
    /// (a stale figure would otherwise pin the max guard above the new thread).
    #[test]
    fn clear_resets_the_thread_cost_with_the_anchor() {
        let mut s = test_session();
        s.status = "idle".into();
        s.claude_session_id = Some("abc-resume".into());
        s.metrics = Some(crate::session::events::RuntimeMetrics {
            input_tokens: Some(1),
            output_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            context_tokens: None,
            context_window: None,
            context_basis: "unknown".into(),
            cost_usd: Some(0.5),
            cost_basis: "estimated".into(),
            measured_at: 1,
            stale: false,
            by_model: vec![crate::session::events::ModelUsageMetrics {
                model: "m".into(),
                input_tokens: Some(1),
                output_tokens: None,
                cache_read_tokens: None,
                cache_write_tokens: None,
                cost_usd: Some(0.5),
                context_window: None,
            }],
        });
        let engine = test_engine_with(s);
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        assert!(matches!(
            apply_clear(&mut map, "s1"),
            ClearOutcome::Cleared { .. }
        ));
        let metrics = map.get("s1").unwrap().metrics.clone().unwrap();
        assert_eq!(metrics.cost_usd, None);
        assert_eq!(metrics.cost_basis, "unknown");
        assert!(metrics.by_model.is_empty());
        assert_eq!(metrics.input_tokens, Some(1)); // the rest of metrics is untouched
    }

    #[test]
    fn clear_refuses_running_session_without_mutating() {
        // A full reset must not race a live turn / mutate the resume anchor mid-stream.
        let mut s = test_session();
        s.status = "running".into();
        s.claude_session_id = Some("abc-resume".into());
        s.context_used_tokens = 42_000;
        s.buf_user("b1", "hello".into());

        let engine = test_engine_with(s);
        let outcome = {
            let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
            apply_clear(&mut map, "s1")
        };
        assert!(matches!(outcome, ClearOutcome::Running));

        let map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let s = map.get("s1").unwrap();
        assert_eq!(s.block_buffer.len(), 1); // untouched
        assert_eq!(s.claude_session_id.as_deref(), Some("abc-resume"));
        assert_eq!(s.context_used_tokens, 42_000);
    }

    #[test]
    fn clear_missing_session_reports_not_found() {
        let engine = test_engine_with(test_session());
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        assert!(matches!(
            apply_clear(&mut map, "nope"),
            ClearOutcome::NotFound
        ));
    }

    #[test]
    fn unqueue_removes_the_matching_pending_prompt() {
        // FR-19: removes the entry whose blockId matches, returns removed:true.
        let mut s = test_session();
        s.status = "running".into();
        s.queue.push_back(("b1".into(), "first".into()));
        s.queue.push_back(("b2".into(), "second".into()));
        let engine = test_engine_with(s);

        let removed = {
            let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
            apply_unqueue(&mut map, "s1", "b1")
        };
        assert_eq!(removed, Some(true));

        let map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let s = map.get("s1").unwrap();
        assert_eq!(s.queue.len(), 1);
        assert_eq!(s.queue.front().unwrap().0, "b2");
        // FR-19: never touches status.
        assert_eq!(s.status, "running");
    }

    #[test]
    fn unqueue_lost_race_reports_not_removed_without_mutating() {
        // FR-19/edge case: the turn already drained it (or it was never
        // queued) — removed:false, queue left exactly as it was.
        let mut s = test_session();
        s.queue.push_back(("b1".into(), "first".into()));
        let engine = test_engine_with(s);

        let removed = {
            let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
            apply_unqueue(&mut map, "s1", "b2")
        };
        assert_eq!(removed, Some(false));

        let map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(map.get("s1").unwrap().queue.len(), 1);
    }

    #[test]
    fn unqueue_on_idle_session_with_empty_queue_is_not_an_error() {
        let engine = test_engine_with(test_session());
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(apply_unqueue(&mut map, "s1", "whatever"), Some(false));
    }

    #[test]
    fn unqueue_unknown_session_reports_not_found() {
        let engine = test_engine_with(test_session());
        let mut map = engine.sessions.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(apply_unqueue(&mut map, "nope", "b1"), None);
    }

    // ---------- pi-turn-controls FR-8: a compaction marks the session busy ----------

    #[test]
    fn skill_sends_are_never_intercepted() {
        // Remediation R1 / spec §2 non-goal: a skill named like an intercepted
        // command passes through byte-for-byte; typed input keeps intercepting.
        for t in ["/usage", "/cost", "/model opus", "/status", "/help"] {
            assert!(
                send_intercept(t, SendSource::Skill).is_none(),
                "{t} from skills_run must pass through"
            );
            assert!(
                send_intercept(t, SendSource::Typed).is_some(),
                "{t} typed must intercept"
            );
        }
        // non-intercepted text is passthrough from both sources
        assert!(send_intercept("/spec something", SendSource::Typed).is_none());
        assert!(send_intercept("/spec something", SendSource::Skill).is_none());
    }
}
