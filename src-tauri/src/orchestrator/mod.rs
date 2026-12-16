//! orchestrator (FRAN-17 / OR-1): the serde mirror of `contract/orchestrator.ts`
//! and the durable shape of a fleet. Spec: `specs/orchestrator.md` §5/§6.
//!
//! Module map:
//!  * `mod.rs`     — the wire model (this file).
//!  * `persist.rs` — `PersistedFleet`, the session-record read/write helpers
//!    and the FR-24 restart normalisation.
//!  * `prompt.rs` — FR-4's appended text, pure.
//!  * `turn.rs` — the per-turn argv (FR-3/FR-4), pure.
//!  * `policy.rs` — FR-7 checks and FR-8 resolution over a snapshot, pure.
//!  * `argv.rs` — FR-11's canonical plan command line, pure.
//!  * `branch.rs` — the plan-time branch check (FR-7/FR-10), pure.
//!  * `fleet.rs` — accepted steps and the `FleetState` view, pure.
//!  * `ticket.rs` — a fleet step cohorte drives, and its epic (jira-epic-cohorte §5).
//!  * `projection.rs` — its state, read from cohorte's documents (its §4.3), pure.
//!  * `queue.rs` — FR-14..FR-18: which steps start, settle, drop, pure.
//!  * `gate.rs` — `OrchestratorGate` (FR-6..FR-11, FR-13) over `GateHost`.
//!  * `allow.rs` — FR-5's `francois` auto-allow grammar, pure.
//!
//! Everything here depends only on leaves (`ipc`, `ticket_ref`, `cli::gate`) and
//! on `cohorte`'s document types; `session` and `jira` depend on it, never the
//! reverse. The commands that need the engine
//! (`orchestrator_create`, `orchestrator_config`, the FR-2 validation ladder,
//! the FR-27 guards) therefore live in `session/commands/orchestrator.rs` and
//! `orchestrator_validate.rs` — the conventions gate forbids the cycle.
pub(crate) mod allow;
pub(crate) mod argv;
pub(crate) mod branch;
pub(crate) mod cli_status;
pub(crate) mod fleet;
pub(crate) mod gate;
pub(crate) mod persist;
pub(crate) mod plan_ticket;
pub(crate) mod policy;
pub(crate) mod projection;
pub(crate) mod prompt;
pub(crate) mod prompt_epic;
pub(crate) mod queue;
pub(crate) mod retry;
pub(crate) mod ticket;
pub(crate) mod turn;

use crate::cli::gate::SpawnRequestId;
use crate::ipc::AppError;
use crate::ticket_ref::TicketRef;
use serde::{Deserialize, Serialize};

/// `INVALID_INPUT` carrying `detail: { field }` (FR-2).
pub(crate) fn field_err(field: &str, message: &str) -> AppError {
    AppError::with_detail(
        crate::ipc::ErrorCode::InvalidInput,
        message,
        serde_json::json!({ "field": field }),
    )
}

/// FR-3 (amendment 2026-12-13): every orchestrator turn runs in Claude Code's
/// `auto` mode, whatever the user's own `defaultMode`. The rules that keep it out
/// of the repositories are `session/adapter/claude_auto.rs`'s.
pub(crate) const PERMISSION_MODE: &str = "auto";

pub(crate) type SessionId = String;
pub(crate) type ProjectId = String;

/// `OrchestratorMarker` (contract/common.ts): presence on `SessionMeta` = the
/// session kind (FR-1).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct OrchestratorMarker {
    pub scope: Vec<ProjectId>,
    /// jira-epic-cohorte: the epic it conducts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epic: Option<TicketRef>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrchestratorLimits {
    pub max_parallel: u32,
    pub max_sessions: u32,
    pub token_budget: u64,
    /// jira-epic-cohorte FR-13, in dollars: ticket steps stop *starting* once it is reached.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_budget_usd: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChildDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    /// Any mode, `bypassPermissions` included — the user's explicit choice in the modal.
    pub permission_mode: String,
    pub worktree: bool,
    pub allow_git: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
}

/// Persisted on the orchestrator's durable record.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrchestratorConfig {
    pub goal: String,
    pub scope: Vec<ProjectId>,
    pub limits: OrchestratorLimits,
    pub child_defaults: ChildDefaults,
    pub ask_before_spawning: bool,
    /// Present iff this orchestrator conducts a Jira epic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epic: Option<ticket::EpicSnapshot>,
}

/// The only four `SessionCreateInput` keys an orchestrator create accepts
/// (FR-3): anything else — `cwd`, `permissionMode`, `profile`, `systemPrompt`
/// — is refused at parse time.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorSessionPick {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrchestratorCreateInput {
    pub name: String,
    pub session: OrchestratorSessionPick,
    pub config: OrchestratorConfig,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlanStep {
    pub name: String,
    pub task: String,
    pub project_id: ProjectId,
    pub project_name: String,
    pub model_id: String,
    pub model_label: String,
    pub permission_mode: String,
    pub worktree: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    /// 1-based, earlier steps only.
    pub after: Vec<u32>,
    /// Present iff it is a *ticket step* (jira-epic-cohorte FR-6): cohorte drives it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket: Option<ticket::TicketStep>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpawnPlan {
    pub request_id: SpawnRequestId,
    pub orchestrator_id: SessionId,
    pub created_at: u64,
    pub steps: Vec<PlanStep>,
    pub argv: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FleetStepState {
    Queued,
    Active,
    Done,
    Failed,
    Dropped,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FleetStep {
    /// `${requestId}:${index}`.
    pub key: String,
    pub request_id: SpawnRequestId,
    /// 1-based position in its accepted plan.
    pub index: u32,
    pub step: PlanStep,
    pub state: FleetStepState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<SessionId>,
    pub after_keys: Vec<String>,
    /// `failed` only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
    /// FR-14a: epoch ms the step became `done` or `failed`; never moves after
    /// (a failed ticket step that runs again loses it).
    /// Absent on every fleet written before the field existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    /// A ticket step only: what cohorte last said of its ticket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cohorte: Option<ticket::StepCohorte>,
    /// A ticket step whose start is in progress (jira-epic-cohorte FR-10): it is still `queued`
    /// and holds a slot. Memory only, and not on the wire.
    #[serde(skip)]
    pub starting: bool,
}

impl FleetStep {
    /// jira-epic-cohorte FR-6: cohorte drives it. Every other step is a session step.
    pub fn is_ticket(&self) -> bool {
        self.step.ticket.is_some()
    }
}

/// Memory-only: recomputed from the children's metrics (FR-23). `active` counts the slots in use,
/// which a ticket step whose PR is open does not hold.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FleetMeters {
    pub active: u32,
    pub max_parallel: u32,
    pub sessions: u32,
    pub max_sessions: u32,
    pub tokens_used: u64,
    pub tokens_partial: bool,
    pub token_budget: u64,
    /// Present iff the orchestrator conducts an epic (jira-epic-cohorte FR-12).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_budget_usd: Option<f64>,
}

/// The wire/memory view of a fleet. NEVER persisted as such: `pending` and
/// `meters` are memory-only (FR-23) — see `persist::PersistedFleet`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FleetState {
    pub orchestrator_id: SessionId,
    pub paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<SpawnPlan>,
    pub steps: Vec<FleetStep>,
    pub meters: FleetMeters,
}

// ---- requests ----

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // reason: the contract's request shape; the commands take the flat wire args (typed in the serde round-trip test)
pub(crate) struct OrchestratorIdInput {
    pub orchestrator_id: SessionId,
}

/// `PlanStep` minus the two display-only fields the core re-derives.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditPlanStep {
    pub name: String,
    pub task: String,
    pub project_id: ProjectId,
    pub model_id: String,
    pub permission_mode: String,
    pub worktree: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    pub after: Vec<u32>,
    /// A ticket step (jira-epic-cohorte FR-6): the user edits its name, order and `after`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket: Option<ticket::TicketStep>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditPlanInput {
    pub request_id: SpawnRequestId,
    pub steps: Vec<EditPlanStep>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Decision {
    Approve,
    Deny,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DecideInput {
    pub request_id: SpawnRequestId,
    pub decision: Decision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // reason: the contract's request shape; the commands take the flat wire args (typed in the serde round-trip test)
pub(crate) struct StepInput {
    pub orchestrator_id: SessionId,
    pub step_key: String,
    /// `startNow` only (jira-epic-cohorte FR-43).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acknowledge_unmerged: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // reason: the contract's request shape; the commands take the flat wire args (typed in the serde round-trip test)
pub(crate) struct SetPausedInput {
    pub orchestrator_id: SessionId,
    pub paused: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // reason: the contract's request shape; the commands take the flat wire args (typed in the serde round-trip test)
pub(crate) struct SetLimitsInput {
    pub orchestrator_id: SessionId,
    pub limits: OrchestratorLimits,
}

// ---- events ----

/// `francois://orchestrator/event`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type")]
pub(crate) enum OrchestratorEvent {
    #[serde(rename = "fleet.update")]
    FleetUpdate { fleet: FleetState },
}

/// `detail.reason` of a `CLI_CAPABILITY_DENIED` from the orchestrator gate.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GateDeniedReason {
    NotOrchestrator,
    Nested,
    Scope,
    Escalation,
    Model,
    Limit,
    Budget,
    Pending,
    Paused,
    /// jira-epic-cohorte FR-27; `detail.why` says which (`plan_ticket::TicketWhy`).
    Ticket,
}

#[cfg(test)]
pub(crate) mod testutil {
    use super::*;

    pub fn plan_step(name: &str) -> PlanStep {
        PlanStep {
            name: name.into(),
            task: "do the thing".into(),
            project_id: "p1".into(),
            project_name: "orbit".into(),
            model_id: "claude-sonnet".into(),
            model_label: "Sonnet".into(),
            permission_mode: "acceptEdits".into(),
            worktree: true,
            branch: Some(format!("feat/{name}")),
            base_ref: Some("main".into()),
            after: vec![],
            ticket: None,
        }
    }

    pub fn step(index: u32, state: FleetStepState, session: Option<&str>) -> FleetStep {
        FleetStep {
            key: format!("r1:{index}"),
            request_id: "r1".into(),
            index,
            step: plan_step(&format!("s{index}")),
            state,
            session_id: session.map(String::from),
            after_keys: vec![],
            error: None,
            ended_at: None,
            cohorte: None,
            starting: false,
        }
    }

    pub fn config() -> OrchestratorConfig {
        OrchestratorConfig {
            goal: "ship it".into(),
            scope: vec!["p1".into(), "p2".into()],
            limits: OrchestratorLimits {
                max_parallel: 4,
                max_sessions: 8,
                token_budget: 3_000_000,
                cost_budget_usd: None,
            },
            child_defaults: ChildDefaults {
                model_id: None,
                permission_mode: "acceptEdits".into(),
                worktree: true,
                allow_git: false,
                base_ref: None,
            },
            ask_before_spawning: true,
            epic: None,
        }
    }

    pub fn meters() -> FleetMeters {
        FleetMeters {
            active: 1,
            max_parallel: 4,
            sessions: 2,
            max_sessions: 8,
            tokens_used: 10,
            tokens_partial: false,
            token_budget: 3_000_000,
            cost_usd: None,
            cost_budget_usd: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testutil::*;
    use super::*;
    use serde_json::{json, Value};

    fn round_trip<T>(v: &T) -> Value
    where
        T: Serialize + for<'de> Deserialize<'de> + PartialEq + std::fmt::Debug,
    {
        let json = serde_json::to_value(v).unwrap();
        let back: T = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(&back, v);
        json
    }

    #[test]
    fn config_is_camel_case_and_omits_absent_optionals() {
        let j = round_trip(&config());
        assert_eq!(j["askBeforeSpawning"], true);
        assert_eq!(j["limits"]["maxParallel"], 4);
        assert_eq!(j["limits"]["tokenBudget"], 3_000_000);
        assert_eq!(j["childDefaults"]["permissionMode"], "acceptEdits");
        assert_eq!(j["childDefaults"]["allowGit"], false);
        assert!(j["childDefaults"].get("modelId").is_none());
        assert!(j["childDefaults"].get("baseRef").is_none());
    }

    #[test]
    fn create_input_session_accepts_only_the_four_picked_keys() {
        let ok = json!({"name":"o","session":{"modelId":"m","accountId":"a","effort":"high","runtime":"native"},
            "config": serde_json::to_value(config()).unwrap()});
        let parsed: OrchestratorCreateInput = serde_json::from_value(ok).unwrap();
        assert_eq!(parsed.session.effort.as_deref(), Some("high"));
        round_trip(&parsed);
        for key in ["cwd", "permissionMode", "profile", "systemPrompt"] {
            let bad = json!({"name":"o","session":{ key: "x" },
                "config": serde_json::to_value(config()).unwrap()});
            assert!(
                serde_json::from_value::<OrchestratorCreateInput>(bad).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn plan_and_spawn_plan_round_trip_camel_case() {
        let j = round_trip(&plan_step("a"));
        assert_eq!(j["projectName"], "orbit");
        assert_eq!(j["modelLabel"], "Sonnet");
        assert_eq!(j["baseRef"], "main");
        let mut s = plan_step("b");
        s.worktree = false;
        s.branch = None;
        s.base_ref = None;
        let j = round_trip(&s);
        assert!(j.get("branch").is_none() && j.get("baseRef").is_none());
        let plan = SpawnPlan {
            request_id: "r1".into(),
            orchestrator_id: "o1".into(),
            created_at: 5,
            steps: vec![plan_step("a")],
            argv: "francois session spawn".into(),
        };
        let j = round_trip(&plan);
        assert_eq!(j["requestId"], "r1");
        assert_eq!(j["orchestratorId"], "o1");
        assert_eq!(j["createdAt"], 5);
    }

    #[test]
    fn fleet_step_state_is_a_lowercase_string() {
        for (state, text) in [
            (FleetStepState::Queued, "queued"),
            (FleetStepState::Active, "active"),
            (FleetStepState::Done, "done"),
            (FleetStepState::Failed, "failed"),
            (FleetStepState::Dropped, "dropped"),
        ] {
            assert_eq!(serde_json::to_value(state).unwrap(), json!(text));
            assert_eq!(
                serde_json::from_value::<FleetStepState>(json!(text)).unwrap(),
                state
            );
        }
    }

    #[test]
    fn fleet_step_round_trips_with_and_without_error() {
        let mut s = step(2, FleetStepState::Failed, Some("c1"));
        s.after_keys = vec!["r1:1".into()];
        s.error = Some(AppError::new(
            crate::ipc::ErrorCode::Internal,
            "turn did not survive",
        ));
        let j = round_trip(&s);
        assert_eq!(j["afterKeys"][0], "r1:1");
        assert_eq!(j["sessionId"], "c1");
        assert_eq!(j["requestId"], "r1");
        assert_eq!(j["error"]["code"], "INTERNAL");
        let j = round_trip(&step(1, FleetStepState::Queued, None));
        assert!(j.get("sessionId").is_none() && j.get("error").is_none());
    }

    #[test]
    fn fleet_step_end_date_round_trips_as_a_number_and_is_omitted_when_absent() {
        let mut s = step(1, FleetStepState::Done, Some("c1"));
        s.ended_at = Some(1_700_000_000_000);
        let j = round_trip(&s);
        assert_eq!(j["endedAt"], json!(1_700_000_000_000_u64));
        s.ended_at = None;
        let j = round_trip(&s);
        assert!(j.get("endedAt").is_none(), "omitted, never null");
    }

    #[test]
    fn fleet_state_and_event_carry_the_fleet_update_tag() {
        let fleet = FleetState {
            orchestrator_id: "o1".into(),
            paused: true,
            pending: None,
            steps: vec![step(1, FleetStepState::Queued, None)],
            meters: meters(),
        };
        let j = round_trip(&fleet);
        assert_eq!(j["orchestratorId"], "o1");
        assert!(j.get("pending").is_none());
        assert_eq!(j["meters"]["tokensPartial"], false);
        assert_eq!(j["meters"]["maxSessions"], 8);
        let ev = OrchestratorEvent::FleetUpdate { fleet };
        let j = round_trip(&ev);
        assert_eq!(j["type"], "fleet.update");
        assert_eq!(j["fleet"]["paused"], true);
        assert!(serde_json::to_string(&ev)
            .unwrap()
            .contains("\"type\":\"fleet.update\""));
    }

    #[test]
    fn request_inputs_round_trip() {
        assert_eq!(
            round_trip(&OrchestratorIdInput {
                orchestrator_id: "o".into()
            })["orchestratorId"],
            "o"
        );
        let j = round_trip(&DecideInput {
            request_id: "r".into(),
            decision: Decision::Deny,
            reason: Some("no".into()),
        });
        assert_eq!(j["decision"], "deny");
        assert_eq!(j["reason"], "no");
        let j = round_trip(&DecideInput {
            request_id: "r".into(),
            decision: Decision::Approve,
            reason: None,
        });
        assert_eq!(j["decision"], "approve");
        assert!(j.get("reason").is_none());
        assert_eq!(
            round_trip(&StepInput {
                orchestrator_id: "o".into(),
                step_key: "r:1".into(),
                acknowledge_unmerged: None,
            })["stepKey"],
            "r:1"
        );
        assert_eq!(
            round_trip(&SetPausedInput {
                orchestrator_id: "o".into(),
                paused: true
            })["paused"],
            true
        );
        let limits = config().limits;
        let j = round_trip(&SetLimitsInput {
            orchestrator_id: "o".into(),
            limits,
        });
        assert_eq!(j["limits"]["maxSessions"], 8);
        let e = EditPlanStep {
            name: "a".into(),
            task: "t".into(),
            project_id: "p1".into(),
            model_id: "m".into(),
            permission_mode: "default".into(),
            worktree: false,
            branch: None,
            base_ref: None,
            after: vec![1],
            ticket: None,
        };
        let j = round_trip(&EditPlanInput {
            request_id: "r".into(),
            steps: vec![e],
        });
        assert_eq!(j["steps"][0]["projectId"], "p1");
        assert!(j["steps"][0].get("projectName").is_none());
    }

    #[test]
    fn gate_denied_reason_is_camel_case() {
        use GateDeniedReason::*;
        for (r, text) in [
            (NotOrchestrator, "notOrchestrator"),
            (Nested, "nested"),
            (Scope, "scope"),
            (Escalation, "escalation"),
            (Model, "model"),
            (Limit, "limit"),
            (Budget, "budget"),
            (Pending, "pending"),
            (Paused, "paused"),
        ] {
            assert_eq!(serde_json::to_value(r).unwrap(), json!(text));
            assert_eq!(
                serde_json::from_value::<GateDeniedReason>(json!(text)).unwrap(),
                r
            );
        }
    }

    #[test]
    fn marker_serializes_scope_only() {
        let m = OrchestratorMarker {
            scope: vec!["p1".into()],
            epic: None,
        };
        assert_eq!(round_trip(&m), json!({"scope":["p1"]}));
    }
}
