//! orchestrator FR-23/FR-24 (durable-sessions): what an orchestrator persists,
//! how it rides a session record, and what a restart makes of it.
//!
//! The persisted shape is its own struct, never `FleetState`: the pending plan
//! and the meters are memory-only (FR-23), and a struct without those fields
//! cannot write them by accident.

use super::{FleetStep, FleetStepState, OrchestratorConfig, OrchestratorMarker};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The orchestrator's own durable record (key `fleet` on its session record).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedFleet {
    pub config: OrchestratorConfig,
    pub paused: bool,
    pub steps: Vec<FleetStep>,
}

/// FR-24. A fleet with queued steps loads paused, and nothing auto-starts; an
/// `active` step whose child is missing or whose turn did not survive becomes
/// `failed`. Pure — `child_turn_alive` is the caller's view of the engine.
pub(crate) fn normalize_on_load(
    mut fleet: PersistedFleet,
    child_turn_alive: impl Fn(&str) -> bool,
) -> PersistedFleet {
    for step in &mut fleet.steps {
        if step.state != FleetStepState::Active {
            continue;
        }
        if step.session_id.as_deref().is_some_and(&child_turn_alive) {
            continue;
        }
        step.state = FleetStepState::Failed;
        step.error = Some(AppError::new(
            ErrorCode::Internal,
            "The session's turn did not survive the restart.",
        ));
    }
    if fleet
        .steps
        .iter()
        .any(|s| s.state == FleetStepState::Queued)
    {
        fleet.paused = true;
    }
    fleet
}

/// Best-effort, like every optional field of a session record: a malformed
/// value loads as absent rather than costing the session its whole record.
fn parse_field<T: for<'de> Deserialize<'de>>(rec: &Value, key: &str) -> Option<T> {
    rec.get(key)
        .filter(|v| !v.is_null())
        .and_then(|v| serde_json::from_value(v.clone()).ok())
}

/// `parentId`, `orchestrator`, `fleet` of a session record. Absent on every
/// record written before this feature.
pub(crate) fn parse_record(
    rec: &Value,
) -> (
    Option<String>,
    Option<OrchestratorMarker>,
    Option<PersistedFleet>,
) {
    let parent_id = rec
        .get("parentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    (
        parent_id,
        parse_field(rec, "orchestrator"),
        parse_field(rec, "fleet"),
    )
}

/// Same omit-not-null convention as `projectId`: a session that is neither a
/// child nor an orchestrator writes none of the three keys.
pub(crate) fn write_record(
    rec: &mut Value,
    parent_id: Option<&String>,
    marker: Option<&OrchestratorMarker>,
    fleet: Option<&PersistedFleet>,
) {
    if let Some(p) = parent_id {
        rec["parentId"] = Value::String(p.clone());
    }
    if let Some(m) = marker {
        rec["orchestrator"] = serde_json::to_value(m).unwrap_or(Value::Null);
    }
    if let Some(f) = fleet {
        rec["fleet"] = serde_json::to_value(f).unwrap_or(Value::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::super::testutil::*;
    use super::*;
    use serde_json::json;

    fn fleet(steps: Vec<FleetStep>) -> PersistedFleet {
        PersistedFleet {
            config: config(),
            paused: false,
            steps,
        }
    }

    #[test]
    fn queued_steps_force_paused() {
        let f = normalize_on_load(
            fleet(vec![
                step(1, FleetStepState::Done, Some("c1")),
                step(2, FleetStepState::Queued, None),
            ]),
            |_| true,
        );
        assert!(f.paused);
        assert_eq!(f.steps[1].state, FleetStepState::Queued);
    }

    #[test]
    fn no_queued_steps_leaves_paused_untouched() {
        let f = normalize_on_load(
            fleet(vec![step(1, FleetStepState::Done, Some("c"))]),
            |_| true,
        );
        assert!(!f.paused);
        let mut p = fleet(vec![]);
        p.paused = true;
        assert!(normalize_on_load(p, |_| true).paused);
    }

    #[test]
    fn active_step_whose_turn_did_not_survive_fails_with_an_error() {
        let f = normalize_on_load(
            fleet(vec![
                step(1, FleetStepState::Active, Some("dead")),
                step(2, FleetStepState::Active, Some("alive")),
                step(3, FleetStepState::Active, None),
                step(4, FleetStepState::Done, Some("d")),
            ]),
            |id| id == "alive",
        );
        assert_eq!(f.steps[0].state, FleetStepState::Failed);
        let e = f.steps[0].error.as_ref().unwrap();
        assert_eq!(e.code, ErrorCode::Internal);
        assert!(e.message.contains("did not survive the restart"));
        assert_eq!(f.steps[1].state, FleetStepState::Active);
        assert!(f.steps[1].error.is_none());
        assert_eq!(f.steps[2].state, FleetStepState::Failed);
        assert_eq!(f.steps[3].state, FleetStepState::Done);
        assert!(f.steps[3].error.is_none());
    }

    #[test]
    fn persisted_fleet_has_no_pending_or_meters() {
        let j = serde_json::to_value(fleet(vec![step(1, FleetStepState::Queued, None)])).unwrap();
        let mut keys: Vec<_> = j.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["config", "paused", "steps"]);
        assert!(!j.to_string().contains("pending"));
        assert!(!j.to_string().contains("meters"));
    }

    #[test]
    fn record_helpers_round_trip_and_omit_when_absent() {
        let mut rec = json!({"id":"o1"});
        write_record(&mut rec, None, None, None);
        assert_eq!(rec, json!({"id":"o1"}));
        let m = OrchestratorMarker {
            scope: vec!["p1".into()],
        };
        let f = fleet(vec![step(1, FleetStepState::Queued, None)]);
        write_record(&mut rec, Some(&"parent".to_string()), Some(&m), Some(&f));
        assert_eq!(rec["parentId"], "parent");
        assert_eq!(rec["orchestrator"], json!({"scope":["p1"]}));
        let (p, mk, fl) = parse_record(&rec);
        assert_eq!((p.as_deref(), mk, fl), (Some("parent"), Some(m), Some(f)));
    }

    #[test]
    fn malformed_values_load_as_absent() {
        let rec = json!({"parentId": 7, "orchestrator": {"scope": 3}, "fleet": "x"});
        assert_eq!(parse_record(&rec), (None, None, None));
        let rec = json!({"parentId": "", "orchestrator": null, "fleet": null});
        assert_eq!(parse_record(&rec), (None, None, None));
    }
}

#[cfg(test)]
mod reserved_tests {
    use super::super::testutil::*;
    use super::*;

    #[test]
    fn a_reservation_that_never_became_a_child_fails_on_restart() {
        let f = normalize_on_load(
            PersistedFleet {
                config: config(),
                paused: false,
                steps: vec![step(1, FleetStepState::Active, None)],
            },
            |_| true, // even if every turn "survived", there is no child to ask about
        );
        assert_eq!(f.steps[0].state, FleetStepState::Failed);
        assert!(f.steps[0].error.is_some());
    }
}
