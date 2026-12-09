//! What the Francois loop tells the session, as `RuntimeEvent`s. The loop
//! executes and decides; this module only builds the events it publishes (the
//! same role `codex::runner::normalize` plays for Codex), so the loop never
//! writes into the session itself.

use crate::ipc::{AppError, ErrorCode};
use crate::session::application::RuntimeEvent;
use crate::session::{build_step_detail, uuid, CommandCard, StepDetail};
use serde_json::Value;

/// FR-19: the exact first-turn notice text, once per session, before the
/// first assistant delta.
const FIRST_TURN_NOTICE: &str =
    "Francois runs its own agent loop on this provider — tool use and formatting differ from Claude Code.";

pub(super) fn first_turn_notice() -> RuntimeEvent {
    RuntimeEvent::CommandOutput {
        block_id: uuid(),
        command: "notice".into(),
        card: CommandCard::Notice {
            text: FIRST_TURN_NOTICE.into(),
        },
    }
}

/// FR-5: one streamed text fragment — appended to the block's transcript text,
/// then typed into the webview at the decoder's own `offset`.
pub(super) fn text_chunk(block_id: &str, text: String, offset: usize) -> [RuntimeEvent; 2] {
    [
        RuntimeEvent::AssistantAppend {
            block_id: block_id.to_string(),
            text: text.clone(),
        },
        RuntimeEvent::AssistantChunk {
            block_id: block_id.to_string(),
            text,
            offset,
        },
    ]
}

/// Finalize whatever text was open when a round ended (`finish_reason:
/// "stop"`, or text ahead of a tool call in the same response). Defensive
/// fallback when no delta ever opened a block but the terminal text is
/// non-empty regardless (not expected from the Chat Completions dialect,
/// which always streams `delta.content` fragments, but never silently drops
/// text from the transcript either way).
pub(super) fn text_final(block_id: &Option<String>, text: &str) -> Option<RuntimeEvent> {
    match block_id {
        Some(block_id) => Some(RuntimeEvent::AssistantFinal {
            block_id: block_id.clone(),
            text: text.to_string(),
        }),
        None if !text.is_empty() => Some(RuntimeEvent::AssistantFinal {
            block_id: uuid(),
            text: text.to_string(),
        }),
        None => None,
    }
}

pub(super) fn tool_started(block_id: &str, tool: &str, summary: &str) -> RuntimeEvent {
    RuntimeEvent::ToolStarted {
        block_id: block_id.to_string(),
        tool: tool.to_string(),
        summary: summary.to_string(),
    }
}

/// `detail` (command-inspect FR-1/FR-10): the settled step's record, when the
/// caller has one — it rides the completion so `hasDetail` is right on the
/// first line ever persisted for the block. The pre-execution error and
/// cancelled paths pass `None` (no completion data exists to capture).
pub(super) fn tool_completed(
    block_id: &str,
    tool: &str,
    meta: &str,
    detail: Option<StepDetail>,
) -> RuntimeEvent {
    RuntimeEvent::ToolCompleted {
        block_id: block_id.to_string(),
        meta: meta.to_string(),
        detail,
        // Same trigger tool_results.rs uses for the Claude path: a file-mutating
        // tool finished, so the diff-view summary needs recomputing.
        affects_workspace: matches!(tool, "Edit" | "Write"),
        tone: None,
        images: Vec::new(),
    }
}

/// FR-7: the context meter, off the round's prompt tokens clamped to the
/// model's window.
pub(super) fn usage(used_tokens: u64) -> RuntimeEvent {
    RuntimeEvent::Usage {
        context_used_tokens: Some(used_tokens),
        input_tokens: None,
        output_tokens: None,
        cost: None,
    }
}

pub(super) fn failure(code: ErrorCode, message: &str) -> RuntimeEvent {
    RuntimeEvent::TurnFailed(AppError::new(code, message))
}

/// command-inspect FR-1/FR-9: assemble this runtime's own `StepDetail` for a
/// settled tool call — its own pure function (mirroring codex/grok's
/// `ToolCapture` split) so the exact record this runtime produces is
/// unit-testable without a session. This runtime executes the tool itself and
/// states neither a separate exit code nor split stderr (`tools::execute`
/// returns one combined string) — both stay `None` here, matching FR-4/FR-6's
/// "absent when the runtime cannot state it" — but `is_error` IS wired through
/// from the caller's gate decision (FR-4: a denial is a failed step even with
/// no exit code).
pub(super) fn openai_step_detail(
    block_id: &str,
    tool: &str,
    cwd: &str,
    runtime: &str,
    started_at: u64,
    ended_at: u64,
    is_error: bool,
    input: &Value,
    result: &str,
) -> StepDetail {
    build_step_detail(
        block_id, tool, cwd, runtime, started_at, ended_at, is_error, None, input, result, None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::StepBody;
    use serde_json::json;

    #[test]
    fn a_bash_call_captures_a_verbatim_command_body_with_no_exit_code_or_stderr() {
        let input = json!({ "command": "npm test", "description": "run the suite" });
        let d = openai_step_detail(
            "b1",
            "Bash",
            "/repo",
            "native",
            100,
            200,
            false,
            &input,
            "14 failed\n",
        );
        assert_eq!(d.block_id, "b1");
        assert_eq!(d.tool, "Bash");
        assert_eq!(d.cwd, "/repo");
        assert_eq!(d.runtime, "native");
        assert_eq!(d.started_at, 100);
        assert_eq!(d.ended_at, Some(200));
        assert!(!d.is_error);
        assert_eq!(d.exit_code, None);
        match d.body {
            StepBody::Command { command, output } => {
                assert_eq!(command.command, "npm test");
                assert_eq!(command.description.as_deref(), Some("run the suite"));
                assert_eq!(output.text, "14 failed\n");
                assert_eq!(output.stderr_lines, None);
            }
            other => panic!("expected a command body, got {other:?}"),
        }
    }

    #[test]
    fn a_read_call_captures_the_generic_pretty_printed_input() {
        let input = json!({ "file_path": "src/x.ts" });
        let d = openai_step_detail(
            "b2",
            "Read",
            "/repo",
            "native",
            0,
            1,
            false,
            &input,
            "file contents",
        );
        assert_eq!(d.tool, "Read");
        match d.body {
            StepBody::Generic { input_json, output } => {
                assert!(input_json.contains("\"file_path\""));
                assert!(input_json.contains("src/x.ts"));
                assert_eq!(output.text, "file contents");
            }
            other => panic!("expected a generic body, got {other:?}"),
        }
    }

    #[test]
    fn a_denied_call_captures_is_error_true_with_no_exit_code() {
        // command-inspect FR-4: a `GateDecision::Deny` never runs the tool,
        // so there is no structured exit code to state — but the step must
        // still read as failed rather than silently succeeding.
        let input = json!({ "command": "rm -rf /" });
        let d = openai_step_detail(
            "b3",
            "Bash",
            "/repo",
            "native",
            0,
            1,
            true,
            &input,
            "Permission denied by a Francois rule.",
        );
        assert!(d.is_error);
        assert_eq!(d.exit_code, None);
    }

    use crate::session::testenv::TestEnv;
    use crate::session::testutil::{test_engine_with, test_session};
    use crate::session::SessionEvent;

    /// The turn's events, through the production reducer into the real
    /// projection — the `SessionEvent` kinds a session's webview receives.
    fn project(events: Vec<RuntimeEvent>) -> (TestEnv, Vec<String>) {
        use crate::session::application::*;
        struct Projection<'a>(&'a TestEnv);
        impl RuntimeEffectPort for Projection<'_> {
            fn apply(&self, _: &RuntimeScope, event: RuntimeEvent) -> Result<(), AppError> {
                crate::session::runtime_bridge::project_runtime_event(self.0, "s1", "/repo", event)
            }
        }
        let env = TestEnv {
            engine: test_engine_with(test_session()),
            ..Default::default()
        };
        let scope = RuntimeScope {
            session_id: "s1".into(),
            turn_id: "t".into(),
            generation: 1,
        };
        let owner = RuntimeOwner::new(scope.clone());
        for (i, event) in events.into_iter().enumerate() {
            let envelope = RuntimeEventEnvelope {
                scope: scope.clone(),
                sequence: i as u64 + 1,
                event,
            };
            apply_event(&owner, &Projection(&env), envelope).unwrap();
        }
        let kinds = env
            .session_events
            .lock()
            .unwrap()
            .iter()
            .map(|e| {
                serde_json::to_value(e).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        (env, kinds)
    }

    #[test]
    fn streamed_text_is_one_append_and_one_chunk_at_the_decoders_offset() {
        let [append, chunk] = text_chunk("a1", "lo".into(), 3);
        assert!(matches!(
            append,
            RuntimeEvent::AssistantAppend { ref block_id, ref text } if block_id == "a1" && text == "lo"
        ));
        assert!(matches!(
            chunk,
            RuntimeEvent::AssistantChunk { ref block_id, ref text, offset: 3 } if block_id == "a1" && text == "lo"
        ));
    }

    #[test]
    fn open_text_finalizes_on_its_block_or_falls_back_to_a_new_one_never_to_nothing() {
        assert!(matches!(
            text_final(&Some("a1".into()), "hi"),
            Some(RuntimeEvent::AssistantFinal { ref block_id, ref text }) if block_id == "a1" && text == "hi"
        ));
        assert!(matches!(
            text_final(&None, "late"),
            Some(RuntimeEvent::AssistantFinal { ref text, .. }) if text == "late"
        ));
        assert!(text_final(&None, "").is_none());
    }

    #[test]
    fn only_a_file_mutating_tool_asks_for_the_diff_to_be_recomputed() {
        for (tool, affects) in [
            ("Edit", true),
            ("Write", true),
            ("Read", false),
            ("Bash", false),
            ("Grep", false),
        ] {
            let event = tool_completed("b", tool, "done", None);
            assert!(
                matches!(event, RuntimeEvent::ToolCompleted { affects_workspace, .. } if affects_workspace == affects),
                "{tool}"
            );
        }
    }

    #[test]
    fn a_failure_is_the_turn_failing_with_its_own_code() {
        let event = failure(ErrorCode::ProviderContextExceeded, "over");
        assert!(matches!(
            event,
            RuntimeEvent::TurnFailed(ref e) if e.code == ErrorCode::ProviderContextExceeded && e.message == "over"
        ));
    }

    /// The `SessionEvent` sequence the loop's pre-seam direct writes produced
    /// for a first turn with text, a tool call and usage: the notice card, the
    /// typed-in text, the round's context figure BEFORE its text settles, then
    /// the tool's start and done.
    #[test]
    fn a_first_turn_projects_the_sequence_the_direct_writes_produced() {
        let mut events = vec![first_turn_notice()];
        events.extend(text_chunk("a1", "Hel".into(), 0));
        events.extend(text_chunk("a1", "lo".into(), 3));
        events.push(usage(1234));
        events.extend(text_final(&Some("a1".into()), "Hello"));
        events.push(tool_started("t1", "Edit", "Edit a.ts"));
        events.push(tool_completed(
            "t1",
            "Edit",
            "ok",
            Some(openai_step_detail(
                "t1",
                "Edit",
                "/repo",
                "native",
                1,
                2,
                false,
                &json!({ "file_path": "a.ts" }),
                "done",
            )),
        ));
        events.push(RuntimeEvent::TurnFinished);
        let (env, kinds) = project(events);
        assert_eq!(
            kinds,
            [
                "command.output",
                "assistant.delta",
                "assistant.delta",
                "context.usage",
                "assistant.done",
                "tool.start",
                "tool.done",
            ]
        );
        let events = env.session_events.lock().unwrap();
        assert!(events.iter().any(|e| matches!(
            e,
            SessionEvent::AssistantDelta { offset: 3, text, .. } if text == "lo"
        )));
        assert!(events.iter().any(|e| matches!(
            e,
            SessionEvent::ToolDone {
                has_detail: Some(true),
                ..
            }
        )));
        drop(events);
        assert_eq!(env.step_details.lock().unwrap().len(), 1);
        assert_eq!(
            env.diff_notes.lock().unwrap().len(),
            1,
            "Edit recomputes the diff"
        );
        env.engine.with_session("s1", |s| {
            assert_eq!(s.context_used_tokens, 1234);
        });
    }

    #[test]
    fn a_corrupt_thread_degrades_without_ending_the_turn() {
        let (_env, kinds) = project(vec![
            RuntimeEvent::ResumeDegraded,
            first_turn_notice(),
            RuntimeEvent::TurnFinished,
        ]);
        assert_eq!(kinds, ["session.resumeFailed", "command.output"]);
    }

    #[test]
    fn the_first_turn_notice_matches_fr19s_exact_wording() {
        assert_eq!(
            FIRST_TURN_NOTICE,
            "Francois runs its own agent loop on this provider — tool use and formatting differ from Claude Code."
        );
    }
}
