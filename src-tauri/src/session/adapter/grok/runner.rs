//! Driving one `grok -p --output-format streaming-json` turn: spawn, read,
//! translate, publish (multi-provider-grok FR-5..FR-9, FR-13..FR-18, FR-27).
//!
//! Same split `codex::runner` documents: a pure `Translator` state machine
//! (`GrokEvent` → `Effect`, in `translate.rs`), `normalize.rs` (`Effect` →
//! `RuntimeEvent`), and this, the thin half that spawns the child and publishes
//! those events through the sink the application layer handed to `begin_turn`.
//! Nothing here writes into the session: the projection does.

use super::args::grok_invocation;
use super::normalize::{failure, normalize};
use super::translate::{Effect, Translator};
use super::wire::{self, GrokEvent};
use super::{GrokAdapter, GrokTurnHandle};
use crate::ipc::AppError;
use crate::ipc::ErrorCode;
use crate::session::adapter::{SessionAdapter, TurnContext, TurnControl};
use crate::session::application::{RuntimeEvent, RuntimeEventSink, RuntimePort, SequencedSink};
use crate::session::*;

use std::io::{BufRead, BufReader};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::AppHandle;

const SANDBOX_UNAVAILABLE_NOTICE: &str =
    "Grok's sandbox (Landlock/Seatbelt) has no Windows implementation — this session runs with no OS-level sandboxing, relying on the model's own cooperation.";

/// The Grok runtime as the application layer starts it. `app` serves the
/// preflight's account read only; the turn itself needs nothing but its context.
pub(crate) struct GrokPort {
    pub(crate) app: AppHandle,
    /// FR-27: this turn owns the session's once-only Windows sandbox notice.
    /// Claimed by the caller (it is a session mutation), published here.
    pub(crate) sandbox_notice: bool,
}

impl RuntimePort for GrokPort {
    fn preflight(&self, ctx: &TurnContext) -> Result<(), AppError> {
        GrokAdapter.preflight(&self.app, ctx)
    }

    fn begin_turn(
        &self,
        ctx: TurnContext,
        sink: Arc<dyn RuntimeEventSink>,
    ) -> Result<Arc<dyn TurnControl>, AppError> {
        begin_turn(ctx, sink, self.sandbox_notice)
    }
}

/// FR-5/FR-8: start the turn. Unlike `claude`/`codex`, the prompt rides the
/// `-p` ARGUMENT, not stdin (see `args.rs`'s module doc) — nothing is written
/// to the child's stdin at all, so it is closed immediately.
fn begin_turn(
    ctx: TurnContext,
    sink: Arc<dyn RuntimeEventSink>,
    sandbox_notice: bool,
) -> Result<Arc<dyn TurnControl>, AppError> {
    let resume = ctx.resume.is_some();
    // response-mode FR-9: grok has no append-system-prompt seam either, so the
    // directive is prefixed to a LOCAL COPY of the prompt — never to `ctx.text`,
    // which is what `turn.rs` buffers the transcript's user block from. FR-10:
    // present only when it can be needed (fresh thread, or a mode this thread
    // has not been told about) — decided when the turn was resolved.
    let prompt = prefixed_prompt(ctx.execution.response_prefix.as_deref(), &ctx.text);
    let (program, argv) = grok_invocation(
        &prompt,
        &ctx.model_id,
        &ctx.session_id,
        resume,
        &ctx.permission_mode,
    );

    // FR-5: the child's own working directory, not a `--cwd` flag — see
    // args.rs's module doc for why.
    // FR-19: this turn runs under its session's account (and session-env FR-7's
    // variables), both resolved into `execution.environment`.
    // FR-5 again: nothing is ever written to stdin (the prompt is argv), so the
    // facade's null stdin stands — an inherited or piped-with-no-writer stdin
    // risks the child blocking on a read that will never resolve.
    let mut child = crate::process_util::spawn(program)
        .args(argv)
        .current_dir(&ctx.cwd)
        .envs(ctx.execution.environment.clone())
        .stdout(Stdio::piped())
        .start()
        .map_err(|e| AppError {
            code: ErrorCode::SpawnFailed,
            message: if e.kind() == std::io::ErrorKind::NotFound {
                crate::vendor_cli::GROK.install_hint.to_string()
            } else {
                format!("could not start grok: {e}")
            },
            detail: None,
            runtime_failure: None,
        })?;

    let stdout = child.stdout.take();
    let child = Arc::new(Mutex::new(child));
    let interrupted = Arc::new(AtomicBool::new(false));
    let handle: Arc<GrokTurnHandle> = Arc::new(GrokTurnHandle {
        child: child.clone(),
        interrupted: interrupted.clone(),
    });

    let sink = SequencedSink::new(ctx.scope.clone(), sink);
    std::thread::spawn(move || {
        let Some(out) = stdout else {
            sink.send(failure("grok produced no output".into()));
            return;
        };
        run_reader(
            &ctx,
            &sink,
            sandbox_notice,
            BufReader::new(out),
            child,
            interrupted,
        )
    });

    Ok(handle)
}

/// What a started child carries before its first line: FR-8's anchor (OUR
/// session id, from the very first turn — a no-op once the session has one),
/// FR-27's notice, and FR-10's record that the thread now carries this mode.
pub(super) fn preamble(ctx: &TurnContext, sandbox_notice: bool) -> Vec<RuntimeEvent> {
    let mut events = Vec::new();
    if ctx.resume.is_none() {
        events.push(RuntimeEvent::ResumeAnchor(ctx.session_id.clone()));
    }
    if sandbox_notice {
        events.push(RuntimeEvent::CommandOutput {
            block_id: uuid(),
            command: "notice".into(),
            card: CommandCard::Notice {
                text: SANDBOX_UNAVAILABLE_NOTICE.into(),
            },
        });
    }
    events.push(RuntimeEvent::PromptDelivered(ctx.response_mode));
    events
}

/// The sink no longer wants this turn: nothing more will be projected, so the
/// child is stopped rather than left to run to completion unobserved.
fn abandon(child: &Mutex<std::process::Child>) {
    let mut child = child.lock().unwrap();
    let _ = child.kill();
    let _ = child.wait();
}

fn run_reader<R: BufRead>(
    ctx: &TurnContext,
    sink: &SequencedSink,
    sandbox_notice: bool,
    reader: R,
    child: Arc<Mutex<std::process::Child>>,
    interrupted: Arc<AtomicBool>,
) {
    for event in preamble(ctx, sandbox_notice) {
        if !sink.send(event) {
            return abandon(&child);
        }
    }

    let mut translator = Translator::new(uuid);
    let mut failed: Option<String> = None;
    let mut completed = false;

    for line in reader.lines() {
        if interrupted.load(Ordering::SeqCst) {
            break;
        }
        let Ok(line) = line else { break };
        let event = wire::parse_line(&line);
        if matches!(event, GrokEvent::Unknown) {
            if let Some(kind) = wire::unrecognised_type(&line) {
                crate::session::stream::log_unrecognised_once("grok", &kind); // audit R2
            }
        }
        if matches!(event, GrokEvent::End { .. }) {
            completed = true;
        }
        for effect in translator.on_event(event) {
            // The turn's failure is decided once the stream ends, so blocks
            // that arrive after it still render.
            if let Effect::Failed(message) = &effect {
                failed.get_or_insert_with(|| message.clone());
                continue;
            }
            for event in normalize(&mut translator, effect, ctx) {
                if !sink.send(event) {
                    return abandon(&child);
                }
            }
        }
    }

    for effect in translator.close_open() {
        for event in normalize(&mut translator, effect, ctx) {
            if !sink.send(event) {
                return abandon(&child);
            }
        }
    }

    let status = child.lock().unwrap().wait();
    let interrupted = interrupted.load(Ordering::SeqCst);

    let error = failed.or_else(|| {
        if interrupted || completed {
            None
        } else {
            Some(match status {
                Ok(s) if !s.success() => format!("grok exited with status {s}"),
                _ => "grok ended without completing the turn".to_string(),
            })
        }
    });

    sink.send(match error {
        Some(message) => failure(message),
        None => RuntimeEvent::TurnFinished,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::application::RuntimeScope;

    fn context(resume: Option<&str>) -> TurnContext {
        TurnContext {
            session_id: "s1".into(),
            block_id: "t".into(),
            text: "hi".into(),
            mode: crate::session::adapter::TurnMode::Normal,
            cwd: "/repo".into(),
            model_id: "grok-4".into(),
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
            response_mode: ResponseMode::Concise,
            scope: RuntimeScope::default(),
            execution: Default::default(),
        }
    }

    #[test]
    fn a_first_turn_anchors_on_our_session_id_before_it_records_the_delivered_mode() {
        let events = preamble(&context(None), false);
        assert!(matches!(
            events.as_slice(),
            [
                RuntimeEvent::ResumeAnchor(anchor),
                RuntimeEvent::PromptDelivered(ResponseMode::Concise),
            ] if anchor == "s1"
        ));
    }

    #[test]
    fn a_resumed_turn_keeps_its_anchor_and_only_confirms_the_mode() {
        let events = preamble(&context(Some("s1")), false);
        assert!(matches!(
            events.as_slice(),
            [RuntimeEvent::PromptDelivered(ResponseMode::Concise)]
        ));
    }

    #[test]
    fn the_sandbox_notice_is_published_only_when_the_turn_owns_it() {
        let with = preamble(&context(Some("s1")), true);
        assert!(matches!(
            with.as_slice(),
            [
                RuntimeEvent::CommandOutput { command, .. },
                RuntimeEvent::PromptDelivered(_),
            ] if command == "notice"
        ));
        assert_eq!(preamble(&context(Some("s1")), false).len(), 1);
    }

    struct Refusing(Mutex<usize>);
    impl RuntimeEventSink for Refusing {
        fn publish(
            &self,
            _: crate::session::application::RuntimeEventEnvelope,
        ) -> Result<crate::session::application::ApplyOutcome, AppError> {
            *self.0.lock().unwrap() += 1;
            Ok(crate::session::application::ApplyOutcome::Closed)
        }
    }

    #[test]
    fn a_sink_that_closes_the_turn_stops_the_reader_at_once() {
        let sink = Arc::new(Refusing(Mutex::new(0)));
        let out = SequencedSink::new(RuntimeScope::default(), sink.clone());
        let child = Arc::new(Mutex::new(
            crate::process_util::spawn(if cfg!(windows) { "cmd" } else { "true" })
                .args(if cfg!(windows) {
                    vec!["/C", "exit"]
                } else {
                    vec![]
                })
                .start()
                .expect("spawns a trivial process"),
        ));
        let lines = "{\"type\":\"text\",\"data\":\"hi\"}
{\"type\":\"text\",\"data\":\"more\"}
";
        run_reader(
            &context(None),
            &out,
            false,
            std::io::Cursor::new(lines),
            child,
            Arc::new(AtomicBool::new(false)),
        );
        assert_eq!(
            *sink.0.lock().unwrap(),
            1,
            "nothing is published past a refusal"
        );
    }
}
