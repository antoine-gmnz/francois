//! Grok's `Effect` → `RuntimeEvent` half: what the translator decided becomes
//! what the application reducer projects (the shape `codex::runner::normalize`
//! documents). Nothing here touches the session — publication is the reader's.

use super::translate::{Effect, ToolCapture, Translator};
use crate::ipc::{AppError, ErrorCode};
use crate::session::application::{RuntimeEvent, TurnContext};
use crate::session::{build_step_detail, StepDetail};

/// command-inspect FR-1/FR-9: assemble this runtime's own `StepDetail` from
/// its `ToolCapture`. Grok's wire states neither an exit code nor any raw
/// output (FR-9), so both stay `None`/empty here, and it never separates
/// stdout/stderr (FR-6).
fn grok_step_detail(block_id: &str, cap: &ToolCapture, cwd: &str, runtime: &str) -> StepDetail {
    build_step_detail(
        block_id,
        &cap.tool,
        cwd,
        runtime,
        cap.started_at,
        cap.ended_at,
        cap.is_error,
        None, // Grok's wire states no exit code
        &cap.input,
        "", // …nor any raw output (FR-9)
        None,
    )
}

/// The turn's failure. A usage/rate-limit message keeps the `UsageLimit` code
/// the session-level failure path always gave it; anything else is `Internal`.
pub(super) fn failure(message: String) -> RuntimeEvent {
    let code = if crate::session::status::is_transient_failure(&message) {
        ErrorCode::UsageLimit
    } else {
        ErrorCode::Internal
    };
    RuntimeEvent::TurnFailed(AppError::new(code, message))
}

/// One effect as the events it projects to, in order. Streamed text is two:
/// the buffer append (the block's transcript text) and the chunk the webview
/// types in at its real `offset`.
pub(super) fn normalize<F: FnMut() -> String>(
    translator: &mut Translator<F>,
    effect: Effect,
    ctx: &TurnContext,
) -> Vec<RuntimeEvent> {
    match effect {
        Effect::TextDelta {
            block_id,
            delta,
            offset,
            ..
        } => vec![
            RuntimeEvent::AssistantAppend {
                block_id: block_id.clone(),
                text: delta.clone(),
            },
            RuntimeEvent::AssistantChunk {
                block_id,
                text: delta,
                offset,
            },
        ],
        Effect::TextDone { block_id, text } => {
            vec![RuntimeEvent::AssistantFinal { block_id, text }]
        }
        Effect::ToolStart {
            block_id,
            tool,
            summary,
        } => vec![RuntimeEvent::ToolStarted {
            block_id,
            tool,
            summary,
        }],
        Effect::ToolDone {
            block_id,
            tool,
            meta,
        } => {
            // command-inspect FR-1/FR-2/FR-9: the detail rides the completion,
            // so `hasDetail` is right the first (and only) time the block is
            // ever persisted (FR-10).
            let detail = translator
                .take_capture(&block_id)
                .map(|capture| grok_step_detail(&block_id, &capture, &ctx.cwd, &ctx.runtime));
            vec![RuntimeEvent::ToolCompleted {
                block_id,
                meta,
                detail,
                affects_workspace: tool == "Edit",
                tone: None,
                images: Vec::new(),
            }]
        }
        Effect::Usage(used) => vec![RuntimeEvent::Usage {
            context_used_tokens: Some(used),
            input_tokens: None,
            output_tokens: None,
            cost: None,
        }],
        Effect::Failed(message) => vec![failure(message)],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::adapter::grok::wire::parse_line;
    use crate::session::application::*;
    use crate::session::testenv::TestEnv;
    use crate::session::testutil::{test_engine_with, test_session};
    use crate::session::{SessionEvent, StepBody};
    use serde_json::json;

    fn counter() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("b{n}")
        }
    }

    fn turn_context(scope: &RuntimeScope) -> TurnContext {
        TurnContext {
            session_id: "s1".into(),
            block_id: "t".into(),
            text: "ls".into(),
            mode: TurnMode::Normal,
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
            resume: None,
            system_prompt: None,
            extra_args: vec![],
            session_env: Default::default(),
            hameau_declarations: Default::default(),
            response_mode: crate::session::response_mode::ResponseMode::Default,
            scope: scope.clone(),
            execution: ExecutionConfig::default(),
        }
    }

    // ---------- grok_step_detail (command-inspect FR-1/FR-9) ----------

    #[test]
    fn a_settled_capture_becomes_a_field_exact_step_detail() {
        let cap = ToolCapture {
            tool: "Bash".to_string(),
            started_at: 100,
            ended_at: 200,
            input: json!({ "command": "npm test" }),
            is_error: true,
        };
        let d = grok_step_detail("b1", &cap, "/repo", "native");
        assert_eq!(d.block_id, "b1");
        assert_eq!(d.tool, "Bash");
        assert_eq!(d.cwd, "/repo");
        assert_eq!(d.runtime, "native");
        assert_eq!(d.started_at, 100);
        assert_eq!(d.ended_at, Some(200));
        assert!(d.is_error);
        assert_eq!(d.exit_code, None); // FR-9: Grok never states one
        match d.body {
            StepBody::Command { command, output } => {
                assert_eq!(command.command, "npm test");
                assert_eq!(output.text, ""); // FR-9: no raw output either
                assert_eq!(output.stderr_lines, None); // FR-6: never splits streams
            }
            other => panic!("expected a command body, got {other:?}"),
        }
    }

    #[test]
    fn a_non_bash_capture_becomes_a_generic_step_detail() {
        let cap = ToolCapture {
            tool: "Read".to_string(),
            started_at: 0,
            ended_at: 1,
            input: json!({ "file_path": "src/x.ts" }),
            is_error: false,
        };
        let d = grok_step_detail("b2", &cap, "/repo", "native");
        assert_eq!(d.tool, "Read");
        assert!(!d.is_error);
        match d.body {
            StepBody::Generic { input_json, .. } => {
                assert!(input_json.contains("src/x.ts"));
            }
            other => panic!("expected a generic body, got {other:?}"),
        }
    }

    // ---------- normalize ----------

    #[test]
    fn streamed_text_appends_to_the_buffer_and_chunks_at_its_real_offset() {
        let mut translator = Translator::new(counter());
        let ctx = turn_context(&RuntimeScope::default());
        let effects: Vec<Effect> = ["Hel", "lo"]
            .iter()
            .flat_map(|t| {
                translator.on_event(parse_line(&format!(r#"{{"type":"text","data":"{t}"}}"#)))
            })
            .collect();
        let events: Vec<RuntimeEvent> = effects
            .into_iter()
            .flat_map(|e| normalize(&mut translator, e, &ctx))
            .collect();
        assert!(matches!(
            events.as_slice(),
            [
                RuntimeEvent::AssistantAppend { text: a1, .. },
                RuntimeEvent::AssistantChunk { text: c1, offset: 0, .. },
                RuntimeEvent::AssistantAppend { text: a2, .. },
                RuntimeEvent::AssistantChunk { text: c2, offset: 3, .. },
            ] if a1 == "Hel" && c1 == "Hel" && a2 == "lo" && c2 == "lo"
        ));
    }

    #[test]
    fn a_failure_keeps_the_code_the_session_level_path_always_gave_it() {
        let code = |message: &str| match failure(message.into()) {
            RuntimeEvent::TurnFailed(error) => error.code,
            _ => panic!("not a failure"),
        };
        assert_eq!(code("grok exited with status 1"), ErrorCode::Internal);
        assert_eq!(code("You hit your usage limit"), ErrorCode::UsageLimit);
    }

    /// The `SessionEvent` sequence the pre-seam `apply` produced for the same
    /// captured turn — text delta, text done, tool start, tool done, text
    /// delta, text done, context usage — now reached through the production
    /// sink and the real projection.
    #[test]
    fn the_captured_exec_turn_projects_through_the_production_sink() {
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
        let ctx = turn_context(&scope);
        let owner = RuntimeOwner::new(scope.clone());
        let mut translator = Translator::new(counter());
        let mut effects: Vec<Effect> = include_str!("fixtures/exec_turn.jsonl")
            .lines()
            .flat_map(|l| translator.on_event(parse_line(l)))
            .collect();
        effects.extend(translator.close_open());
        let mut events = super::super::runner::preamble(&ctx, false);
        for effect in effects {
            events.extend(normalize(&mut translator, effect, &ctx));
        }
        events.push(RuntimeEvent::TurnFinished);
        for (i, event) in events.into_iter().enumerate() {
            let envelope = RuntimeEventEnvelope {
                scope: scope.clone(),
                sequence: i as u64 + 1,
                event,
            };
            assert_eq!(
                apply_event(&owner, &Projection(&env), envelope).unwrap(),
                ApplyOutcome::Applied
            );
        }
        let kinds: Vec<String> = env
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
        assert_eq!(
            kinds,
            [
                "assistant.delta",
                "assistant.done",
                "tool.start",
                "tool.done",
                "assistant.delta",
                "assistant.done",
                "context.usage",
            ]
        );
        assert!(env.session_events.lock().unwrap().iter().any(|e| matches!(
            e,
            SessionEvent::ToolDone {
                has_detail: Some(true),
                ..
            }
        )));
        assert_eq!(env.step_details.lock().unwrap().len(), 1);
        assert!(
            env.diff_notes.lock().unwrap().is_empty(),
            "a Read is not a workspace edit"
        );
        env.engine.with_session("s1", |s| {
            // FR-8: OUR id is the anchor from the first turn.
            assert_eq!(s.claude_session_id.as_deref(), Some("s1"));
            assert_eq!(
                s.response_mode_sent,
                Some(crate::session::ResponseMode::Default)
            );
            assert_eq!(s.context_used_tokens, 812 + 45);
            let text = s
                .block_buffer
                .iter()
                .filter(|b| b.text.contains("summary"))
                .count();
            assert_eq!(text, 1, "the second reply is one finished block");
        });
    }
}
