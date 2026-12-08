//! `SessionEnv` — what the NDJSON parse path (`stream/*`, plus the handful of
//! `stdio`/`agents`/`workflows`/`workflow_watch` helpers it calls into) needs
//! from its environment, abstracted behind a trait instead of a live
//! `AppHandle` (multi-provider-seam FR-6).
//!
//! `AppHandle` implements it by delegating to the exact pre-existing
//! functions (`emit`, `persist`, `append_transcript`, …) — so production
//! behaviour is byte-for-byte unchanged. A test builds a `TestEnv` that owns
//! its own `Engine` and collects every emission into a `Vec`, which is what
//! makes a golden replay of a captured stream possible at all: this crate
//! wires up no `AppHandle` test harness (see `session/testutil.rs`), so
//! nothing reachable from a unit test may require a live one.
//!
//! Everywhere else in this domain keeps calling the free `emit(app, ev)`
//! function with its existing `&AppHandle` signature, unchanged — only the
//! parse path (and what it calls) takes `&dyn SessionEnv`.

use super::*;

use crate::diff::on_tool_done;
use tauri::{AppHandle, Manager};

pub trait SessionEnv: Send + Sync {
    fn engine(&self) -> &Engine;
    fn emit_session(&self, ev: SessionEvent);
    fn emit_agent(&self, ev: AgentEvent);
    fn emit_workflow_detail(&self, ev: WorkflowDetailEvent);
    fn emit_remote(&self, _session_id: &str, _state: &super::remote::RemoteState) {}
    fn persist(&self);
    /// Legacy observation environments never publish native capability snapshots.
    fn publish_meta(&self, _session_id: &str) {}
    fn commit_anchor(&self, _session_id: &str, _anchor: &str) -> Result<(), AppError> {
        Err(AppError::new(
            ErrorCode::SettingsWriteFailed,
            "Native session storage is unavailable.",
        ))
    }
    fn append_transcript(&self, session_id: &str, block: &BufBlock);
    /// command-inspect FR-1: append one settled step's `StepDetail` to its
    /// session's sidecar — unconditional, like `append_transcript`, which is
    /// what lets `hasDetail` (FR-10) be set `true` for every settled tool block.
    fn append_step_detail(&self, session_id: &str, detail: &StepDetail);
    /// FR-16: a file-mutating tool (Edit/Write) finished — recompute the diff
    /// summary. Named for the effect, not the call, so a test double can be a
    /// no-op without pretending to understand the diff domain.
    fn note_file_diff(&self, session_id: &str, cwd: &str);
    /// orchestrator-session FR-17: a claude-code turn completed with this
    /// input + output usage (`None` = reported none). Default: nothing — a
    /// test double has no orchestrator to charge.
    fn note_turn_tokens(&self, _session_id: &str, _tokens: Option<u64>) {}
    /// The installed-skills/commands inventory for `cwd` (slash-menu FR-3/4),
    /// injected rather than read straight off disk — the parse path's own
    /// review finding: `discover_skills` walks the LIVE `~/.claude/skills`,
    /// `~/.claude/plugins/marketplaces` and `~/.claude/settings.json`, which
    /// made the golden replay diverge on every machine whose installed
    /// skills differ from the capture machine's (and fail outright on CI,
    /// where `~/.claude` never exists). A test double returns a fixed list
    /// instead of touching the filesystem at all.
    fn discover_commands(&self, cwd: &str) -> Vec<SkillInfo>;
    /// tool-images: decode a settled result's image parts to files the webview
    /// can read. Default: none — a test double or a runtime without disk keeps
    /// the row and simply shows no images.
    fn store_tool_images(
        &self,
        _session_id: &str,
        _block_id: &str,
        _images: &[crate::session::tool_images::RawToolImage],
    ) -> Vec<crate::session::tool_images::ToolImage> {
        Vec::new()
    }
}

impl SessionEnv for AppHandle {
    fn emit_remote(&self, session_id: &str, state: &super::remote::RemoteState) {
        super::remote::emit_status(self, session_id, state);
    }
    fn publish_meta(&self, session_id: &str) {
        if let Some(meta) = self.engine().with_session(session_id, |s| s.meta(self)) {
            self.emit_session(SessionEvent::Meta { meta });
        }
    }
    fn commit_anchor(&self, session_id: &str, anchor: &str) -> Result<(), AppError> {
        persistence::persist_anchor(self, self.state::<Engine>().inner(), session_id, anchor)
    }
    fn engine(&self) -> &Engine {
        self.state::<Engine>().inner()
    }
    fn emit_session(&self, ev: SessionEvent) {
        crate::session::emit(self, ev);
    }
    fn emit_agent(&self, ev: AgentEvent) {
        emit_agent_event(self, ev);
    }
    fn emit_workflow_detail(&self, ev: WorkflowDetailEvent) {
        emit_workflow_event(self, ev);
    }
    fn persist(&self) {
        crate::session::persist(self, self.state::<Engine>().inner());
    }
    fn note_turn_tokens(&self, session_id: &str, tokens: Option<u64>) {
        crate::session::orchestration::note_turn_tokens(self, session_id, tokens);
    }
    fn append_transcript(&self, session_id: &str, block: &BufBlock) {
        crate::session::append_transcript(self, session_id, block);
    }
    fn append_step_detail(&self, session_id: &str, detail: &StepDetail) {
        crate::session::append_step_detail(self, session_id, detail);
    }
    fn note_file_diff(&self, session_id: &str, cwd: &str) {
        on_tool_done(self, session_id, cwd);
    }
    fn discover_commands(&self, cwd: &str) -> Vec<SkillInfo> {
        crate::session::discover_skills(cwd)
    }
    fn store_tool_images(
        &self,
        session_id: &str,
        block_id: &str,
        images: &[crate::session::tool_images::RawToolImage],
    ) -> Vec<crate::session::tool_images::ToolImage> {
        match crate::session::tool_images::images_root(self) {
            Some(root) => {
                crate::session::tool_images::store_images(&root, session_id, block_id, images)
            }
            None => Vec::new(),
        }
    }
}

// core-architecture-wave3 FR-3: `pub` under the `harness` feature for the same
// reason `testutil` is — `benches/` needs a `SessionEnv` and cannot see this one
// otherwise.
#[cfg(any(test, feature = "harness"))]
pub mod testenv {
    use super::*;
    use std::sync::Mutex;

    /// FR-6/FR-18: a capturing `SessionEnv` — owns its own `Engine` (never the
    /// production managed one) and records every emission in arrival order,
    /// so a golden replay test can assert the exact `SessionEvent` sequence.
    #[derive(Default)]
    pub struct TestEnv {
        pub engine: Engine,
        pub session_events: Mutex<Vec<SessionEvent>>,
        pub agent_events: Mutex<Vec<AgentEvent>>,
        pub workflow_events: Mutex<Vec<WorkflowDetailEvent>>,
        pub persist_calls: Mutex<u32>,
        pub persist_failure: Mutex<Option<AppError>>,
        /// When set, anchors commit through the real atomic `sessions.json`
        /// writer at this path (process-session-continuity restart tests).
        pub anchor_file: Mutex<Option<std::path::PathBuf>>,
        pub transcript_appends: Mutex<Vec<(String, String)>>, // (sessionId, blockId)
        pub diff_notes: Mutex<Vec<(String, String)>>,         // (sessionId, cwd)
        /// command-inspect: (sessionId, StepDetail) for every capture — lets a
        /// test assert exactly what would have been written, without an
        /// `AppHandle` to write it through.
        pub step_details: Mutex<Vec<(String, StepDetail)>>,
        /// tool-images: when set, images decode through the real writer
        /// under this dir; unset keeps the trait default (no images).
        pub tool_images_root: Option<std::path::PathBuf>,
    }

    impl SessionEnv for TestEnv {
        fn publish_meta(&self, session_id: &str) {
            if let Some(meta) = self.engine.with_session(session_id, |s| {
                let kind = match s.agent_runtime {
                    AgentRuntime::Codex => crate::account::AccountKind::CodexCli,
                    AgentRuntime::Grok => crate::account::AccountKind::GrokCli,
                    AgentRuntime::Francois => crate::account::AccountKind::OpenAiCompatible,
                    AgentRuntime::Pi => crate::account::AccountKind::Pi,
                    AgentRuntime::ClaudeCode => crate::account::AccountKind::ClaudeCodeOauth,
                };
                s.meta(&testutil::fake_accounts().with(&s.account_id, kind))
            }) {
                self.emit_session(SessionEvent::Meta { meta });
            }
        }
        fn commit_anchor(&self, session_id: &str, anchor: &str) -> Result<(), AppError> {
            if let Some(error) = self.persist_failure.lock().unwrap().clone() {
                return Err(error);
            }
            if let Some(path) = self.anchor_file.lock().unwrap().clone() {
                return persistence::persist_anchor_at(&self.engine, session_id, anchor, &path);
            }
            self.engine.with_session_mut(session_id, |session| {
                if session.claude_session_id.as_deref() != Some(anchor) {
                    session.response_mode_sent = None;
                }
                session.claude_session_id = Some(anchor.into());
            });
            self.persist();
            Ok(())
        }
        fn engine(&self) -> &Engine {
            &self.engine
        }
        fn emit_session(&self, ev: SessionEvent) {
            self.session_events.lock().unwrap().push(ev);
        }
        fn emit_agent(&self, ev: AgentEvent) {
            self.agent_events.lock().unwrap().push(ev);
        }
        fn emit_workflow_detail(&self, ev: WorkflowDetailEvent) {
            self.workflow_events.lock().unwrap().push(ev);
        }
        fn persist(&self) {
            *self.persist_calls.lock().unwrap() += 1;
        }
        fn append_transcript(&self, session_id: &str, block: &BufBlock) {
            self.transcript_appends
                .lock()
                .unwrap()
                .push((session_id.to_string(), block.block_id.clone()));
        }
        fn append_step_detail(&self, session_id: &str, detail: &StepDetail) {
            self.step_details
                .lock()
                .unwrap()
                .push((session_id.to_string(), detail.clone()));
        }
        fn note_file_diff(&self, session_id: &str, cwd: &str) {
            self.diff_notes
                .lock()
                .unwrap()
                .push((session_id.to_string(), cwd.to_string()));
        }
        fn discover_commands(&self, _cwd: &str) -> Vec<SkillInfo> {
            fixed_command_inventory()
        }
        fn store_tool_images(
            &self,
            session_id: &str,
            block_id: &str,
            images: &[crate::session::tool_images::RawToolImage],
        ) -> Vec<crate::session::tool_images::ToolImage> {
            match &self.tool_images_root {
                Some(root) => {
                    crate::session::tool_images::store_images(root, session_id, block_id, images)
                }
                None => Vec::new(),
            }
        }
    }

    /// The fixed stand-in `discover_commands` returns instead of touching
    /// disk — reproducible on any machine and on CI, where the real
    /// `~/.claude` never exists. `fixtures/turn.expected.json`'s
    /// `session.commands` skill entries are generated from exactly this
    /// list (golden_replay_produces_the_locked_session_event_sequence).
    pub fn fixed_command_inventory() -> Vec<SkillInfo> {
        vec![
            SkillInfo {
                name: "seam-fixture-skill-one".into(),
                description: "fixed inventory injected via SessionEnv::discover_commands, not the live disk (multi-provider-seam FR-6)".into(),
                installed: true,
                scope: Some("user".into()),
                kind: Some("skill".into()),
                plugin_id: None,
                invocation: None,
                source: None,
                source_path: None,
                loaded: None,
                unavailable_reason: None,
            },
            SkillInfo {
                name: "seam-fixture-skill-two".into(),
                description: "second fixed entry, same reason".into(),
                installed: true,
                scope: Some("user".into()),
                kind: Some("skill".into()),
                plugin_id: None,
                invocation: None,
                source: None,
                source_path: None,
                loaded: None,
                unavailable_reason: None,
            },
        ]
    }
}
