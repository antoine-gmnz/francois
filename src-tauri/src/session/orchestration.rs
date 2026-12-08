//! orchestrator-session — the session side of the orchestrator seam.
//!
//! An orchestrator is an ordinary session carrying an `OrchestratorConfig`
//! (`SessionMeta.orchestrator`, FR-2); a child is an ordinary session carrying
//! `parentSessionId` (cli-companion FR-28, mirrored here with its exact shape).
//! Both values are stored on `Session`, so their serde mirrors live HERE, in
//! the domain that persists them.
//!
//! Everything else — plan, scheduler, guardrails, budget — belongs to the
//! `orchestrator` domain, which depends on `session`. `session` must never
//! name `crate::orchestrator` back (the gate's domain-cycle rule), so the few
//! moments the session engine has to tell the orchestrator something (a
//! create to validate, a status change, a removal, a turn's usage, the
//! per-turn system prompt) go through the `OrchestrationHooks` trait below,
//! registered once from the crate root's `.setup()` — the same inversion
//! `teardown::register_teardown` uses. No hook registered (every unit test)
//! ⇒ every notification is a no-op and an orchestrator create is refused.

use super::*;
use std::sync::OnceLock;

// ---------- contract mirrors (contract/orchestrator-session.ts) ----------

/// `OrchestratorLimits`. `tokenBudget` is `null` (never omitted) for "no budget".
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorLimits {
    pub max_parallel: u32,
    pub max_sessions: u32,
    pub token_budget: Option<u64>,
}

/// `OrchestratorChildDefaults`. Optional keys are omitted, never `null`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorChildDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    pub worktree: bool,
    pub allow_git: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
}

/// `OrchestratorConfig` — set at creation only; only `limits` changes
/// afterwards (FR-2, `orchestrator_updateLimits`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorConfig {
    pub goal: String,
    pub scope: Vec<String>,
    pub limits: OrchestratorLimits,
    pub child_defaults: OrchestratorChildDefaults,
    pub ask_before_spawn: bool,
    pub allow_nested: bool,
}

// ---------- the hook seam ----------

/// What the session engine tells the orchestrator domain. Implemented by
/// `crate::orchestrator`, registered from the crate root.
pub trait OrchestrationHooks: Send + Sync {
    /// FR-1: validate an orchestrator create BEFORE anything is created.
    /// `account_id` is the already-resolved account; `has_parent` is whether
    /// the input also carried `parentSessionId`.
    fn validate_create(
        &self,
        app: &AppHandle,
        config: &OrchestratorConfig,
        account_id: &str,
        has_parent: bool,
    ) -> Result<(), AppError>;
    /// FR-2/§6: an orchestrator session was just inserted.
    fn created(&self, app: &AppHandle, session_id: &str);
    /// A `session.status` / `session.removed` event left the core.
    fn session_event(&self, app: &AppHandle, ev: &SessionEvent);
    /// FR-17: a claude-code turn of `session_id` completed; `tokens` is its
    /// input + output, `None` when the turn reported no usage.
    fn turn_tokens(&self, app: &AppHandle, session_id: &str, tokens: Option<u64>);
    /// FR-3: the core-owned system prompt for an orchestrator turn. `None` for
    /// any other session. Its text never crosses IPC.
    fn system_prompt(&self, app: &AppHandle, session_id: &str) -> Option<String>;
}

static HOOKS: OnceLock<Box<dyn OrchestrationHooks>> = OnceLock::new();

/// Register the orchestrator hooks. Called ONCE from `.setup()`; a second
/// call is ignored (same rationale as `register_teardown`).
pub fn register_orchestration(hooks: Box<dyn OrchestrationHooks>) {
    let _ = HOOKS.set(hooks);
}

fn hooks() -> Option<&'static dyn OrchestrationHooks> {
    HOOKS.get().map(|h| h.as_ref())
}

/// FR-1 entry point for `session_create`.
pub(crate) fn validate_orchestrator_create(
    app: &AppHandle,
    config: &OrchestratorConfig,
    account_id: &str,
    has_parent: bool,
) -> Result<(), AppError> {
    match hooks() {
        Some(h) => h.validate_create(app, config, account_id, has_parent),
        None => Err(AppError::new(
            ErrorCode::InvalidInput,
            "orchestrators are unavailable",
        )),
    }
}

pub(crate) fn orchestrator_created(app: &AppHandle, session_id: &str) {
    if let Some(h) = hooks() {
        h.created(app, session_id);
    }
}

/// Called by `events::emit` for every event; only status changes and
/// removals are forwarded.
pub(crate) fn observe_event(app: &AppHandle, ev: &SessionEvent) {
    if matches!(
        ev,
        SessionEvent::Status { .. } | SessionEvent::Removed { .. }
    ) {
        if let Some(h) = hooks() {
            h.session_event(app, ev);
        }
    }
}

pub(crate) fn note_turn_tokens(app: &AppHandle, session_id: &str, tokens: Option<u64>) {
    if let Some(h) = hooks() {
        h.turn_tokens(app, session_id, tokens);
    }
}

pub(crate) fn orchestrator_system_prompt(app: &AppHandle, session_id: &str) -> Option<String> {
    hooks().and_then(|h| h.system_prompt(app, session_id))
}

/// FR-17: a `result` line's per-turn usage → input + output tokens. `None`
/// when the line carries no usage or neither counter (the turn "reports no
/// usage" and makes the budget partial).
pub(crate) fn turn_tokens_of(result_line: &Value) -> Option<u64> {
    let usage = result_line.get("usage")?;
    let input = usage.get("input_tokens").and_then(Value::as_u64);
    let output = usage.get("output_tokens").and_then(Value::as_u64);
    match (input, output) {
        (None, None) => None,
        (i, o) => Some(i.unwrap_or(0).saturating_add(o.unwrap_or(0))),
    }
}

/// cli-companion FR-28 (mirrored): an unknown `parentSessionId` refuses the
/// create with SESSION_NOT_FOUND. Blank is "no parent".
pub(crate) fn check_parent(engine: &Engine, parent: Option<&str>) -> Result<(), AppError> {
    match parent.filter(|p| !p.trim().is_empty()) {
        Some(p) if engine.with_session(p, |_| ()).is_none() => Err(AppError::new(
            ErrorCode::SessionNotFound,
            "no such parent session",
        )),
        _ => Ok(()),
    }
}

// ---------- engine reads for the orchestrator domain ----------

/// One session as the scheduler sees it (FR-10 item 3/4).
#[derive(Clone, Debug, PartialEq)]
pub struct ChildView {
    pub status: String,
    pub queue_empty: bool,
}

impl ChildView {
    /// FR-10 item 3: `starting | running | awaiting_*`.
    pub fn is_live(&self) -> bool {
        status::is_busy(&self.status)
    }
    /// FR-10 item 4: `idle`/`done` with an empty queue.
    pub fn is_settled(&self) -> bool {
        (self.status == status::IDLE || self.status == "done") && self.queue_empty
    }
}

impl Engine {
    /// `Some(config)` ⇔ `session_id` exists and is an orchestrator.
    pub fn orchestrator_config(&self, session_id: &str) -> Option<OrchestratorConfig> {
        self.with_session(session_id, |s| s.orchestrator.clone())
            .flatten()
    }

    /// `None` ⇔ unknown session; `Some(None)` ⇔ exists, not an orchestrator.
    pub fn orchestrator_lookup(&self, session_id: &str) -> Option<Option<OrchestratorConfig>> {
        self.with_session(session_id, |s| s.orchestrator.clone())
    }

    /// The stored parent, or `None` (no parent / unknown session). Never
    /// re-validated: a dangling id is returned as stored.
    pub fn parent_of(&self, session_id: &str) -> Option<String> {
        self.with_session(session_id, |s| s.parent_session_id.clone())
            .flatten()
    }

    /// Every session whose `parentSessionId` is `parent`, by id.
    pub fn children_of(&self, parent: &str) -> HashMap<String, ChildView> {
        self.sessions_guard()
            .values()
            .filter(|s| s.parent_session_id.as_deref() == Some(parent))
            .map(|s| {
                (
                    s.id.clone(),
                    ChildView {
                        status: s.status.clone(),
                        queue_empty: s.queue.is_empty(),
                    },
                )
            })
            .collect()
    }

    /// The view of one session, whatever its parent. `None` ⇔ unknown.
    pub fn child_view(&self, session_id: &str) -> Option<ChildView> {
        self.with_session(session_id, |s| ChildView {
            status: s.status.clone(),
            queue_empty: s.queue.is_empty(),
        })
    }

    /// Every orchestrator session id.
    pub fn orchestrator_ids(&self) -> Vec<String> {
        self.sessions_guard()
            .values()
            .filter(|s| s.orchestrator.is_some())
            .map(|s| s.id.clone())
            .collect()
    }

    /// FR-17: replace an orchestrator's limits (the ONLY mutable part of its
    /// config, FR-2). Returns the fresh meta, `None` when the session is
    /// unknown or not an orchestrator.
    pub fn set_orchestrator_limits(
        &self,
        accounts: &dyn crate::account::AccountKinds,
        session_id: &str,
        limits: OrchestratorLimits,
    ) -> Option<SessionMeta> {
        self.with_session_mut(session_id, |s| {
            let config = s.orchestrator.as_mut()?;
            config.limits = limits;
            Some(s.meta(accounts))
        })
        .flatten()
    }
}

/// Persist + publish a session's meta after an orchestrator-side mutation.
pub fn publish_session_meta(app: &AppHandle, session_id: &str) {
    let engine = app.state::<Engine>();
    persist(app, &engine);
    if let Some(meta) = engine.with_session(session_id, |s| s.meta(app)) {
        emit(app, SessionEvent::Meta { meta });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::{test_engine_with, test_session};
    use serde_json::json;

    fn config() -> OrchestratorConfig {
        serde_json::from_value(json!({
            "goal": "ship it", "scope": ["p1"],
            "limits": { "maxParallel": 4, "maxSessions": 8, "tokenBudget": null },
            "childDefaults": { "worktree": true, "allowGit": false },
            "askBeforeSpawn": true, "allowNested": false
        }))
        .unwrap()
    }

    #[test]
    fn config_round_trips_the_contract_shape() {
        let v = serde_json::to_value(config()).unwrap();
        assert_eq!(v["limits"]["tokenBudget"], Value::Null);
        assert_eq!(
            v["childDefaults"],
            json!({ "worktree": true, "allowGit": false })
        );
        assert_eq!(v["askBeforeSpawn"], json!(true));
        assert_eq!(v["allowNested"], json!(false));
    }

    #[test]
    fn turn_tokens_sum_input_and_output_and_none_without_usage() {
        let line = json!({ "type": "result",
            "usage": { "input_tokens": 5, "cache_read_input_tokens": 3_400_000, "output_tokens": 100 } });
        assert_eq!(turn_tokens_of(&line), Some(105));
        assert_eq!(turn_tokens_of(&json!({ "type": "result" })), None);
        assert_eq!(
            turn_tokens_of(&json!({ "type": "result", "usage": {} })),
            None
        );
        assert_eq!(
            turn_tokens_of(&json!({ "type": "result", "usage": { "output_tokens": 3 } })),
            Some(3)
        );
    }

    #[test]
    fn unknown_parent_is_session_not_found_and_blank_is_no_parent() {
        let engine = test_engine_with(test_session());
        assert!(check_parent(&engine, None).is_ok());
        assert!(check_parent(&engine, Some("  ")).is_ok());
        assert!(check_parent(&engine, Some("s1")).is_ok());
        assert_eq!(
            check_parent(&engine, Some("nope")).unwrap_err().code,
            ErrorCode::SessionNotFound
        );
    }

    #[test]
    fn children_of_lists_only_sessions_naming_the_parent() {
        let engine = test_engine_with(test_session());
        let mut child = test_session();
        child.id = "c1".into();
        child.parent_session_id = Some("s1".into());
        child.status = "running".into();
        engine.sessions_guard().insert("c1".into(), child);
        let kids = engine.children_of("s1");
        assert_eq!(kids.len(), 1);
        assert!(kids["c1"].is_live());
        assert!(engine.children_of("c1").is_empty());
        assert_eq!(engine.parent_of("c1").as_deref(), Some("s1"));
        assert_eq!(engine.parent_of("s1"), None);
    }

    #[test]
    fn only_limits_change_and_only_on_an_orchestrator() {
        let mut s = test_session();
        s.orchestrator = Some(config());
        let engine = test_engine_with(s);
        let limits = OrchestratorLimits {
            max_parallel: 2,
            max_sessions: 3,
            token_budget: Some(50_000),
        };
        let accounts = crate::session::testutil::fake_accounts();
        let meta = engine
            .set_orchestrator_limits(&accounts, "s1", limits.clone())
            .unwrap();
        let v = serde_json::to_value(meta).unwrap();
        assert_eq!(v["orchestrator"]["limits"]["tokenBudget"], json!(50_000));
        assert_eq!(engine.orchestrator_config("s1").unwrap().goal, "ship it");
        assert_eq!(engine.orchestrator_ids(), vec!["s1".to_string()]);

        let plain = test_engine_with(test_session());
        assert!(plain
            .set_orchestrator_limits(&accounts, "s1", limits)
            .is_none());
        assert_eq!(plain.orchestrator_lookup("s1"), Some(None));
        assert_eq!(plain.orchestrator_lookup("zz"), None);
    }

    #[test]
    fn child_view_settled_means_idle_or_done_with_an_empty_queue() {
        let v = |status: &str, queue_empty| ChildView {
            status: status.into(),
            queue_empty,
        };
        assert!(v("idle", true).is_settled());
        assert!(v("done", true).is_settled());
        assert!(!v("idle", false).is_settled());
        assert!(!v("running", true).is_settled());
        assert!(v("awaiting_approval", true).is_live());
        assert!(!v("error", true).is_live());
    }
}
