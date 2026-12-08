//! orchestrator-session (specs/orchestrator-session.md) — the `orchestrator`
//! domain.
//!
//! An orchestrator is a claude-code session created with an
//! `OrchestratorConfig`. It proposes a plan of child sessions; the CORE owns
//! that plan: it validates it, waits for the user's decision, spawns the
//! approved steps under the limits and schedules dependencies. Children are
//! ordinary sessions whose `parentSessionId` is the orchestrator.
//!
//! Layering: this domain depends on `session` (and `project`, `account`,
//! `diff`); `session` never names it back — it calls the
//! `session::OrchestrationHooks` this domain implements (`hooks.rs`),
//! registered from the crate root. The config value types therefore live in
//! `session::orchestration` (the session record stores them) and are
//! re-exported here.
//!
//! Module map (one concern each, tests beside the code):
//!  * `config` — FR-1 creation validation, limit ranges.
//!  * `plan` — FR-5..FR-9, FR-12: step validation, argv preview, proposal,
//!    decision, withdrawal.
//!  * `scheduler` — FR-10, FR-11, FR-13: the ready-step decision and the spawn.
//!  * `guardrails` — FR-14..FR-16, FR-20/FR-21: the CLI-facing checks.
//!  * `budget` — FR-17 token accounting.
//!  * `persistence` — the `<session>.orchestrator.json` sidecar, relaunch.
//!  * `prompt` — FR-3, the core-owned system prompt.
//!  * `hooks` — the `session::OrchestrationHooks` implementation.
//!  * `commands` — the six `orchestrator_*` Tauri commands.
//!
//! Lock order: `Orchestrators::scheduling` (outermost, serialises scheduler
//! runs and spawns) → `Engine.sessions` → `Orchestrators::entries`. The
//! entries lock is never held while the engine lock is taken, a file is
//! written, an event is emitted or a process is spawned.

mod budget;
mod commands;
mod config;
mod guardrails;
mod hooks;
mod persistence;
mod plan;
mod prompt;
mod scheduler;

pub use commands::*;
pub use guardrails::{
    check_decide_guardrail, check_spawn_guardrails, orchestrator_status, record_direct_spawn,
    resolve_caller,
};
pub use hooks::OrchestratorHooks;
pub use persistence::load_all;
pub use plan::{propose_plan, withdraw_plan, PlanProposal};

pub use crate::session::{OrchestratorChildDefaults, OrchestratorConfig, OrchestratorLimits};

use crate::ipc::{AppError, ErrorCode};
use crate::session::{ChildView, Engine, SessionEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{mpsc, Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

// ---------- contract mirrors (contract/orchestrator-session.ts) ----------

/// `PlanStepInput` (and `PlanStepEdit`, whose `project` is an id — the same
/// resolution accepts both). Optional keys are omitted, never `null`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanStepInput {
    pub name: String,
    pub project: String,
    pub brief: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depends_on: Option<Vec<u32>>,
}

/// `PlanStepState`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlanStepState {
    Draft,
    Queued,
    Spawned,
    Blocked,
    Failed,
    Dropped,
}

/// `PlanStep`. `sessionId` is set ⇔ `spawned`; `error` ⇔ `failed`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub index: u32,
    pub name: String,
    pub project_id: String,
    pub brief: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub depends_on: Vec<u32>,
    pub state: PlanStepState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub argv_preview: String,
}

/// `PlanState`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlanState {
    Proposed,
    Approved,
    Denied,
    Withdrawn,
}

/// `OrchestratorPlan` — the latest plan only.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorPlan {
    pub id: String,
    pub state: PlanState,
    pub steps: Vec<PlanStep>,
    pub proposed_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided_at: Option<u64>,
}

/// `OrchestratorState` — what `orchestrator_get` returns and
/// `orchestrator.update` carries. `liveChildren`/`budgetReached` are derived
/// (§6), never stored.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorState {
    pub session_id: String,
    pub plan: Option<OrchestratorPlan>,
    pub paused: bool,
    pub tokens_used: u64,
    pub tokens_partial: bool,
    pub budget_reached: bool,
    pub spawned_total: u32,
    pub live_children: u32,
}

/// `PlanProposeResult` (CLI) — the decision plus the plan as decided.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PlanProposeResult {
    pub decision: PlanDecision,
    pub plan: OrchestratorPlan,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlanDecision {
    Approved,
    Denied,
    Withdrawn,
}

/// `OrchestratorStopAllResult`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct OrchestratorStopAllResult {
    pub interrupted: Vec<String>,
}

// ---------- the persisted record (§6 sidecar) ----------

/// `<session>.orchestrator.json` — `{plan, paused, tokensUsed, tokensPartial,
/// spawnedTotal}`. Written on every change, deleted with the session.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorRecord {
    #[serde(default)]
    pub plan: Option<OrchestratorPlan>,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub tokens_used: u64,
    #[serde(default)]
    pub tokens_partial: bool,
    #[serde(default)]
    pub spawned_total: u32,
}

/// §6: derive the wire state from the record, the config and the children's
/// live meta.
pub(crate) fn state_of(
    session_id: &str,
    record: &OrchestratorRecord,
    config: &OrchestratorConfig,
    children: &HashMap<String, ChildView>,
) -> OrchestratorState {
    OrchestratorState {
        session_id: session_id.to_string(),
        plan: record.plan.clone(),
        paused: record.paused,
        tokens_used: record.tokens_used,
        tokens_partial: record.tokens_partial,
        budget_reached: budget::budget_reached(&config.limits, record.tokens_used),
        spawned_total: record.spawned_total,
        live_children: children.values().filter(|c| c.is_live()).count() as u32,
    }
}

// ---------- managed state ----------

/// A `plan.propose` call blocked on the user's decision (FR-8), keyed by
/// orchestrator id (§6: held in memory only).
pub(crate) struct PendingProposal {
    pub(crate) plan_id: String,
    pub(crate) reply: mpsc::Sender<PlanProposeResult>,
}

#[derive(Default)]
pub(crate) struct Entry {
    pub(crate) record: OrchestratorRecord,
    pub(crate) pending: Option<PendingProposal>,
    /// What was last written to the sidecar / emitted — so an unchanged
    /// record is not rewritten and an unchanged state is not re-emitted.
    last_saved: Option<Value>,
    last_emitted: Option<Value>,
}

/// Every orchestrator's in-memory record + pending proposal. Managed state.
#[derive(Default)]
pub struct Orchestrators {
    entries: Mutex<HashMap<String, Entry>>,
    /// Serialises scheduler runs and spawns (outermost lock, see module doc).
    scheduling: Mutex<()>,
}

impl Orchestrators {
    fn entries(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(crate) fn scheduling(&self) -> MutexGuard<'_, ()> {
        self.scheduling.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Lock, hand `f` the orchestrator's entry (created empty on first
    /// touch), unlock. `f` must not lock anything else.
    pub(crate) fn with_entry<T>(&self, id: &str, f: impl FnOnce(&mut Entry) -> T) -> T {
        let mut map = self.entries();
        f(map.entry(id.to_string()).or_default())
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.entries().is_empty()
    }

    pub(crate) fn contains(&self, id: &str) -> bool {
        self.entries().contains_key(id)
    }

    pub(crate) fn remove(&self, id: &str) -> Option<Entry> {
        self.entries().remove(id)
    }

    /// The orchestrators whose current plan has a step spawned as `child`.
    pub(crate) fn owners_of_step_session(&self, child: &str) -> Vec<String> {
        self.entries()
            .iter()
            .filter(|(_, e)| {
                e.record.plan.as_ref().is_some_and(|p| {
                    p.steps
                        .iter()
                        .any(|s| s.session_id.as_deref() == Some(child))
                })
            })
            .map(|(id, _)| id.clone())
            .collect()
    }
}

// ---------- shared helpers ----------

/// Every command: unknown ⇒ SESSION_NOT_FOUND; not an orchestrator ⇒
/// INVALID_INPUT 'not an orchestrator'.
pub(crate) fn require_orchestrator(
    engine: &Engine,
    session_id: &str,
) -> Result<OrchestratorConfig, AppError> {
    match engine.orchestrator_lookup(session_id) {
        None => Err(AppError::new(ErrorCode::SessionNotFound, "no such session")),
        Some(None) => Err(not_an_orchestrator()),
        Some(Some(config)) => Ok(config),
    }
}

pub(crate) fn not_an_orchestrator() -> AppError {
    AppError::new(ErrorCode::InvalidInput, "not an orchestrator")
}

/// The current derived state of one orchestrator. `None` ⇔ the session is
/// gone or not an orchestrator.
pub(crate) fn current_state(app: &AppHandle, session_id: &str) -> Option<OrchestratorState> {
    let engine = app.try_state::<Engine>()?;
    let registry = app.try_state::<Orchestrators>()?;
    let config = engine.orchestrator_config(session_id)?;
    let children = engine.children_of(session_id);
    Some(registry.with_entry(session_id, |e| {
        state_of(session_id, &e.record, &config, &children)
    }))
}

/// Persist the record if it changed and emit `orchestrator.update` if the
/// derived state changed. Every mutation path ends here. Returns the state.
pub(crate) fn commit(app: &AppHandle, session_id: &str) -> Option<OrchestratorState> {
    let engine = app.try_state::<Engine>()?;
    let registry = app.try_state::<Orchestrators>()?;
    let config = engine.orchestrator_config(session_id)?;
    let children = engine.children_of(session_id);
    let (state, save, emit) = registry.with_entry(session_id, |e| {
        let state = state_of(session_id, &e.record, &config, &children);
        let record = serde_json::to_value(&e.record).ok();
        let save = (record != e.last_saved).then(|| e.record.clone());
        e.last_saved = record;
        let wire = serde_json::to_value(&state).ok();
        let emit = (wire != e.last_emitted).then(|| wire.clone()).flatten();
        e.last_emitted = wire;
        (state, save, emit)
    });
    if let Some(record) = save {
        persistence::save(app, session_id, &record);
    }
    if let Some(state) = emit {
        crate::session::emit(app, SessionEvent::OrchestratorUpdate { state });
    }
    Some(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config(budget: Option<u64>) -> OrchestratorConfig {
        serde_json::from_value(json!({
            "goal": "g", "scope": ["p1"],
            "limits": { "maxParallel": 2, "maxSessions": 4, "tokenBudget": budget },
            "childDefaults": { "worktree": false, "allowGit": false },
            "askBeforeSpawn": true, "allowNested": false
        }))
        .unwrap()
    }

    fn view(status: &str) -> ChildView {
        ChildView {
            status: status.into(),
            queue_empty: true,
        }
    }

    #[test]
    fn state_derives_live_children_and_budget_from_record_and_children() {
        let record = OrchestratorRecord {
            tokens_used: 20_000,
            spawned_total: 3,
            ..Default::default()
        };
        let children = HashMap::from([
            ("a".to_string(), view("running")),
            ("b".to_string(), view("awaiting_input")),
            ("c".to_string(), view("idle")),
        ]);
        let s = state_of("o", &record, &config(Some(10_000)), &children);
        assert_eq!(s.live_children, 2);
        assert!(s.budget_reached);
        assert!(!state_of("o", &record, &config(None), &children).budget_reached);
        assert!(!state_of("o", &record, &config(Some(30_000)), &children).budget_reached);
    }

    #[test]
    fn state_serializes_to_the_contract_shape() {
        let s = state_of(
            "o",
            &OrchestratorRecord::default(),
            &config(None),
            &HashMap::new(),
        );
        assert_eq!(
            serde_json::to_value(s).unwrap(),
            json!({ "sessionId": "o", "plan": null, "paused": false, "tokensUsed": 0,
                "tokensPartial": false, "budgetReached": false, "spawnedTotal": 0,
                "liveChildren": 0 })
        );
    }

    #[test]
    fn a_plan_step_omits_absent_optionals_and_states_are_lowercase() {
        let step = PlanStep {
            index: 1,
            name: "api".into(),
            project_id: "p1".into(),
            brief: "do it".into(),
            branch: None,
            model: None,
            depends_on: vec![],
            state: PlanStepState::Queued,
            session_id: None,
            error: None,
            argv_preview: "francois new".into(),
        };
        assert_eq!(
            serde_json::to_value(&step).unwrap(),
            json!({ "index": 1, "name": "api", "projectId": "p1", "brief": "do it",
                "dependsOn": [], "state": "queued", "argvPreview": "francois new" })
        );
        let input: PlanStepInput = serde_json::from_value(
            json!({ "name": "a", "project": "web", "brief": "b", "dependsOn": [1] }),
        )
        .unwrap();
        assert_eq!(input.depends_on, Some(vec![1]));
        assert_eq!(
            serde_json::to_value(PlanDecision::Withdrawn).unwrap(),
            json!("withdrawn")
        );
    }

    #[test]
    fn the_record_round_trips_and_tolerates_missing_keys() {
        let record: OrchestratorRecord = serde_json::from_value(json!({})).unwrap();
        assert_eq!(record, OrchestratorRecord::default());
        let v = serde_json::to_value(&record).unwrap();
        assert_eq!(
            v,
            json!({ "plan": null, "paused": false, "tokensUsed": 0, "tokensPartial": false,
                "spawnedTotal": 0 })
        );
    }

    #[test]
    fn owners_of_step_session_finds_the_plan_holding_the_child() {
        let registry = Orchestrators::default();
        registry.with_entry("o", |e| {
            e.record.plan = Some(OrchestratorPlan {
                id: "plan".into(),
                state: PlanState::Approved,
                steps: vec![PlanStep {
                    index: 1,
                    name: "a".into(),
                    project_id: "p".into(),
                    brief: "b".into(),
                    branch: None,
                    model: None,
                    depends_on: vec![],
                    state: PlanStepState::Spawned,
                    session_id: Some("c1".into()),
                    error: None,
                    argv_preview: String::new(),
                }],
                proposed_at: 1,
                decided_at: Some(2),
            })
        });
        assert_eq!(registry.owners_of_step_session("c1"), vec!["o".to_string()]);
        assert!(registry.owners_of_step_session("zz").is_empty());
        assert!(registry.contains("o"));
        assert!(registry.remove("o").is_some());
        assert!(!registry.contains("o"));
    }
}
