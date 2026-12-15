//! jira-epic-cohorte §5: the serde mirror of a **ticket step** — a fleet step cohorte drives — and
//! of the epic its orchestrator conducts. Types only; what moves them is `projection.rs`.

use super::ProjectId;
use crate::cohorte::PullRequest;
use crate::ipc::AppError;
use crate::ticket_ref::TicketRef;
use serde::{Deserialize, Serialize};

/// Why a ticket of an epic cannot be taken (FR-4): the first that applies, in this order.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EpicExclusion {
    Done,
    ProjectNotMapped,
    Ambiguous,
    NoCohorte,
    CohorteReading,
    KeyTooLong,
}

/// `EpicSnapshot`: identities only, no Jira prose (FR-25).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EpicSnapshot {
    pub epic: TicketRef,
    /// The epic's, and so each child's: inside a fleet a bare key names one ticket.
    pub site: String,
    pub children: Vec<EpicSnapshotChild>,
    pub taken_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EpicSnapshotChild {
    #[serde(rename = "ref")]
    pub ticket: TicketRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<ProjectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    pub blocked_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excluded: Option<EpicExclusion>,
    pub chosen: bool,
    /// Planned, then no longer a child of the epic (FR-32).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub left_epic: bool,
}

/// `PlanStep.ticket`: its presence makes the step a ticket step (FR-6).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TicketStep {
    #[serde(rename = "ref")]
    pub ticket: TicketRef,
    /// The cohorte root.
    pub root: String,
    /// Epoch ms: when the plan was accepted (§4.3 row 6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<u64>,
    /// cohorte's ticket id, once filed or adopted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cohorte_id: Option<String>,
    /// The Claude account it was filed with (FR-22).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    /// The steps that were not merged when it was started anyway (FR-43).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_without: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub host_removed: bool,
}

/// What the driver asks of the engine to host a ticket step (jira-epic-cohorte FR-21): an ordinary
/// session in the mapped project's root, child of the orchestrator, with no first turn.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct HostRequest {
    pub orchestrator_id: String,
    pub ticket: TicketRef,
    pub root: String,
    pub cohorte_id: String,
    pub session_name: String,
}

/// Why a queued ticket step does not start, or why cohorte cannot be read.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TicketHold {
    NotFiled,
    Cp0,
    FetchFailed,
    TakeFailed,
    CohorteUnavailable,
    CohorteMissing,
}

/// What *Stop all* got from this step's drive (FR-50).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StepPause {
    Requested,
    Unsupported,
    NotPausable,
    Elsewhere,
    Failed,
}

/// `FleetStep.cohorte`: the last projection, kept so that a card has something to show before the
/// first snapshot. `status`, `phase` and `pr` are `null` on the wire when there is none.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StepCohorte {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub phase: Option<String>,
    #[serde(default)]
    pub pr: Option<PullRequest>,
    pub cost_usd: f64,
    pub holds_slot: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold: Option<TicketHold>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_error: Option<AppError>,
    /// Commits of the default branch that its own branch lacks (FR-23).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behind: Option<u32>,
    /// On the wire, never on disk: `persist::write_record` takes it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause: Option<StepPause>,
}

#[cfg(test)]
pub(crate) mod testutil {
    use super::*;
    use crate::orchestrator::testutil::{config, step};
    use crate::orchestrator::{FleetStep, FleetStepState, OrchestratorConfig};

    pub const ROOT: &str = "/w/orbit";
    pub const SITE: &str = "acme.atlassian.net";

    pub fn ticket_ref(key: &str) -> TicketRef {
        TicketRef {
            id: key.rsplit('-').next().unwrap_or_default().into(),
            key: key.into(),
            url: format!("https://{SITE}/browse/{key}"),
            summary: "Retry the state".into(),
            kind: "Story".into(),
            site: Some(SITE.into()),
        }
    }

    /// A ticket step filed as `cohorte_id`, accepted at `accepted_at`.
    pub fn ticket_step(index: u32, state: FleetStepState, cohorte_id: &str) -> FleetStep {
        let mut s = step(index, state, None);
        s.step.ticket = Some(TicketStep {
            ticket: ticket_ref(&format!("ORB-{index}")),
            root: ROOT.into(),
            accepted_at: Some(1_000),
            cohorte_id: Some(cohorte_id.into()),
            account_id: None,
            started_without: None,
            host_removed: false,
        });
        s
    }

    /// `config()` of an orchestrator that conducts an epic.
    pub fn epic_config() -> OrchestratorConfig {
        let mut c = config();
        c.epic = Some(EpicSnapshot {
            epic: ticket_ref("ORB-400"),
            site: SITE.into(),
            children: vec![EpicSnapshotChild {
                ticket: ticket_ref("ORB-1"),
                project_id: Some("p1".into()),
                root: Some(ROOT.into()),
                blocked_by: vec!["ORB-2".into()],
                excluded: None,
                chosen: true,
                left_epic: false,
            }],
            taken_at: 900,
        });
        c
    }
}

#[cfg(test)]
mod tests {
    use super::testutil::*;
    use super::*;
    use crate::cohorte::PullRequestState;
    use crate::ipc::ErrorCode;
    use crate::orchestrator::{FleetStep, FleetStepState, OrchestratorMarker, StepInput};
    use serde_json::{json, Value};

    fn round_trip<T>(v: &T) -> Value
    where
        T: Serialize + for<'de> Deserialize<'de> + PartialEq + std::fmt::Debug,
    {
        let json = serde_json::to_value(v).unwrap();
        assert_eq!(&serde_json::from_value::<T>(json.clone()).unwrap(), v);
        json
    }

    #[test]
    fn a_ticket_step_round_trips_and_omits_what_is_absent() {
        let mut t = ticket_step(1, FleetStepState::Queued, "orb-1")
            .step
            .ticket
            .unwrap();
        let j = round_trip(&t);
        assert_eq!(j["ref"]["key"], "ORB-1");
        assert_eq!(j["cohorteId"], "orb-1");
        assert_eq!(j["acceptedAt"], 1_000);
        for absent in ["accountId", "startedWithout", "hostRemoved", "ticket"] {
            assert!(j.get(absent).is_none(), "{absent}");
        }
        t.account_id = Some("a1".into());
        t.started_without = Some(vec!["r1:2".into()]);
        t.host_removed = true;
        let j = round_trip(&t);
        assert_eq!(j["startedWithout"], json!(["r1:2"]));
        assert_eq!(j["hostRemoved"], true);
    }

    #[test]
    fn what_cohorte_said_of_a_step_round_trips_with_nulls_and_omissions() {
        assert_eq!(
            round_trip(&StepCohorte::default()),
            json!({"status": null, "phase": null, "pr": null, "costUsd": 0.0, "holdsSlot": false})
        );
        let full = StepCohorte {
            status: Some("pr".into()),
            phase: Some("pr".into()),
            pr: Some(PullRequest {
                number: 7,
                url: "https://github.com/o/r/pull/7".into(),
                state: PullRequestState::Open,
                checks: None,
            }),
            cost_usd: 1.5,
            holds_slot: false,
            hold: Some(TicketHold::TakeFailed),
            hold_error: Some(AppError::new(ErrorCode::CohorteCliFailed, "no")),
            behind: Some(3),
            pause: Some(StepPause::NotPausable),
        };
        let j = round_trip(&full);
        assert_eq!(
            j["pr"],
            json!({"number": 7, "url": "https://github.com/o/r/pull/7", "state": "OPEN", "checks": null})
        );
        assert_eq!(
            (&j["hold"], &j["pause"]),
            (&json!("takeFailed"), &json!("notPausable"))
        );
        assert_eq!(j["holdError"]["code"], "COHORTE_CLI_FAILED");
        assert_eq!(j["behind"], 3);
    }

    #[test]
    fn holds_and_pauses_are_the_contracts_words() {
        use TicketHold::*;
        for (v, text) in [
            (NotFiled, "notFiled"),
            (Cp0, "cp0"),
            (FetchFailed, "fetchFailed"),
            (TakeFailed, "takeFailed"),
            (CohorteUnavailable, "cohorteUnavailable"),
            (CohorteMissing, "cohorteMissing"),
        ] {
            assert_eq!(round_trip(&v), json!(text));
        }
        for (v, text) in [
            (StepPause::Requested, "requested"),
            (StepPause::Unsupported, "unsupported"),
            (StepPause::NotPausable, "notPausable"),
            (StepPause::Elsewhere, "elsewhere"),
            (StepPause::Failed, "failed"),
        ] {
            assert_eq!(round_trip(&v), json!(text));
        }
    }

    #[test]
    fn the_epic_rides_the_config_and_the_marker() {
        let mut c = epic_config();
        c.limits.cost_budget_usd = Some(25.0);
        let j = round_trip(&c);
        assert_eq!(j["limits"]["costBudgetUsd"], 25.0);
        assert_eq!(j["epic"]["epic"]["key"], "ORB-400");
        assert_eq!(j["epic"]["site"], SITE);
        assert_eq!(j["epic"]["takenAt"], 900);
        assert_eq!(
            j["epic"]["children"][0],
            json!({"ref": ticket_ref("ORB-1"), "projectId": "p1", "root": ROOT,
                "blockedBy": ["ORB-2"], "chosen": true})
        );
        let m = OrchestratorMarker {
            scope: vec!["p1".into()],
            epic: Some(ticket_ref("ORB-400")),
        };
        assert_eq!(round_trip(&m)["epic"]["key"], "ORB-400");
    }

    #[test]
    fn a_start_in_progress_is_never_on_the_wire() {
        let mut s = ticket_step(1, FleetStepState::Queued, "orb-1");
        s.starting = true;
        let j = serde_json::to_value(&s).unwrap();
        assert!(j.get("starting").is_none());
        assert!(!serde_json::from_value::<FleetStep>(j).unwrap().starting);
    }

    #[test]
    fn start_now_carries_the_acknowledgement() {
        let j = round_trip(&StepInput {
            orchestrator_id: "o".into(),
            step_key: "r:1".into(),
            acknowledge_unmerged: Some(true),
        });
        assert_eq!(j["acknowledgeUnmerged"], true);
    }
}
