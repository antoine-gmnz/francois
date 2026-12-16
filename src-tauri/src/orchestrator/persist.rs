//! orchestrator FR-23/FR-24 (durable-sessions): what an orchestrator persists,
//! how it rides a session record, and what a restart makes of it.
//!
//! The persisted shape is its own struct, never `FleetState`: the pending plan
//! and the meters are memory-only (FR-23), and a struct without those fields
//! cannot write them by accident.

use super::queue::set_failed;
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

/// Every live fleet, for a domain that moves steps without knowing the engine: `jira` feeds it
/// cohorte's documents (jira-epic-cohorte FR-15). `session` implements it and the crate root
/// installs it, as it does the gate.
pub(crate) trait FleetStore: Send + Sync {
    /// Runs `f` on each fleet under the engine's lock; the fleets it says changed are saved and
    /// shown.
    fn update(&self, f: &dyn Fn(&mut PersistedFleet) -> bool);
}

/// Managed state.
pub(crate) struct FleetSlot(pub(crate) std::sync::Arc<dyn FleetStore>);

/// jira-epic-cohorte FR-15, FR-21: the way back from the driver (`jira::epic_drive`) to the engine —
/// *this fleet changed* and *this step has its host*. `session` implements it and the crate root
/// installs it, so that `jira` never names `session`.
pub(crate) trait FleetHost: Send + Sync {
    /// Every orchestrator that has a fleet.
    fn orchestrators(&self) -> Vec<String>;
    /// Runs `f` on one fleet under the engine's lock; when it says the fleet changed, it is saved and
    /// shown. `false` when there is no such fleet. No command may run inside `f`.
    fn with_fleet(
        &self,
        orchestrator_id: &str,
        f: &mut dyn FnMut(&mut PersistedFleet) -> bool,
    ) -> bool;
    /// A live session that already works this ticket (FR-21: it is used as it is).
    fn live_host(&self, ticket: &crate::ticket_ref::TicketRef) -> Option<String>;
    /// Creates the host session (jira-cohorte-bridge FR-9b, with `parentId`): its id.
    fn host(&self, request: &super::ticket::HostRequest) -> Result<String, AppError>;
}

/// Managed state.
pub(crate) struct FleetHostSlot(pub(crate) std::sync::Arc<dyn FleetHost>);

/// FR-24. A fleet with queued steps loads paused, and nothing auto-starts; an
/// `active` step whose child is missing or whose turn did not survive becomes
/// `failed`, dated `now` — when the failure was found, since nothing recorded
/// when the turn died. A ticket step is left as it is (jira-epic-cohorte FR-14):
/// cohorte went on without Francois. Pure — `child_turn_alive` is the caller's view of the engine.
pub(crate) fn normalize_on_load(
    mut fleet: PersistedFleet,
    child_turn_alive: impl Fn(&str) -> bool,
    now: u64,
) -> PersistedFleet {
    for step in &mut fleet.steps {
        if step.state != FleetStepState::Active || step.is_ticket() {
            continue;
        }
        if step.session_id.as_deref().is_some_and(&child_turn_alive) {
            continue;
        }
        set_failed(
            step,
            AppError::new(
                ErrorCode::Internal,
                "The session's turn did not survive the restart.",
            ),
            now,
        );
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
        let mut f = f.clone();
        // jira-epic-cohorte §6: what *Stop all* got from a drive is memory only.
        for c in f.steps.iter_mut().filter_map(|s| s.cohorte.as_mut()) {
            c.pause = None;
        }
        rec["fleet"] = serde_json::to_value(f).unwrap_or(Value::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::super::testutil::*;
    use super::*;
    use serde_json::json;

    const NOW: u64 = 9_000;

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
            NOW,
        );
        assert!(f.paused);
        assert_eq!(f.steps[1].state, FleetStepState::Queued);
    }

    #[test]
    fn no_queued_steps_leaves_paused_untouched() {
        let f = normalize_on_load(
            fleet(vec![step(1, FleetStepState::Done, Some("c"))]),
            |_| true,
            NOW,
        );
        assert!(!f.paused);
        let mut p = fleet(vec![]);
        p.paused = true;
        assert!(normalize_on_load(p, |_| true, NOW).paused);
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
            NOW,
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
        // FR-24: dated when found; the steps that did not move are left alone.
        let dates: Vec<_> = f.steps.iter().map(|s| s.ended_at).collect();
        assert_eq!(dates, [Some(NOW), None, Some(NOW), None]);
    }

    #[test]
    fn a_restart_never_moves_an_end_date_already_recorded() {
        let mut done = step(1, FleetStepState::Done, Some("c1"));
        done.ended_at = Some(5);
        let mut failed = step(2, FleetStepState::Failed, Some("c2"));
        failed.ended_at = Some(6);
        let f = normalize_on_load(fleet(vec![done, failed]), |_| false, NOW);
        let dates: Vec<_> = f.steps.iter().map(|s| s.ended_at).collect();
        assert_eq!(dates, [Some(5), Some(6)]);
    }

    /// `parse_field` turns a serde error into a missing fleet, so this asserts
    /// the steps themselves came back. The JSON is what v0.102.0 wrote.
    #[test]
    fn a_fleet_written_before_end_dates_loads_whole_with_none() {
        let step = |index: u32, state: &str| {
            json!({
                "key": format!("r1:{index}"), "requestId": "r1", "index": index,
                "step": {
                    "name": "a", "task": "t", "projectId": "p1", "projectName": "orbit",
                    "modelId": "m", "modelLabel": "M", "permissionMode": "acceptEdits",
                    "worktree": false, "after": []
                },
                "state": state, "sessionId": format!("c{index}"), "afterKeys": []
            })
        };
        let rec = json!({"fleet": {
            "config": {
                "goal": "g", "scope": ["p1"],
                "limits": {"maxParallel": 4, "maxSessions": 8, "tokenBudget": 3_000_000},
                "childDefaults": {"permissionMode": "acceptEdits", "worktree": true, "allowGit": false},
                "askBeforeSpawning": true
            },
            "paused": false,
            "steps": [step(1, "done"), step(2, "failed"), step(3, "dropped")]
        }});
        let fleet = parse_record(&rec).2.expect("the old fleet still parses");
        let fleet = normalize_on_load(fleet, |_| false, NOW);
        assert_eq!(fleet.steps.len(), 3);
        assert!(fleet.steps.iter().all(|s| s.ended_at.is_none()));
        let mut back = json!({});
        write_record(&mut back, None, None, Some(&fleet));
        assert_eq!(back, rec, "an absent date is omitted on save too");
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
            epic: None,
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

/// jira-epic-cohorte FR-6, FR-14, §6.
#[cfg(test)]
mod ticket_tests {
    use super::super::ticket::testutil::*;
    use super::super::ticket::{StepCohorte, StepPause};
    use super::*;
    use serde_json::json;

    fn fleet() -> PersistedFleet {
        let mut steps = vec![
            ticket_step(1, FleetStepState::Active, "orb-1"),
            ticket_step(2, FleetStepState::Active, "orb-2"),
        ];
        steps[0].session_id = Some("host".into());
        steps[0].cohorte = Some(StepCohorte {
            phase: Some("autopilot".into()),
            cost_usd: 1.5,
            holds_slot: true,
            ..StepCohorte::default()
        });
        PersistedFleet {
            config: epic_config(),
            paused: false,
            steps,
        }
    }

    #[test]
    fn reloading_a_fleet_with_two_running_tickets_fails_nothing() {
        let mut rec = json!({});
        write_record(&mut rec, None, None, Some(&fleet()));
        let loaded = parse_record(&rec).2.unwrap();
        let f = normalize_on_load(loaded, |_| false, 9_000);
        assert_eq!(f, fleet(), "with the last known stage, and not paused");
    }

    #[test]
    fn a_fleet_with_a_queued_ticket_loads_paused() {
        let mut f = fleet();
        f.steps
            .push(ticket_step(3, FleetStepState::Queued, "orb-3"));
        let f = normalize_on_load(f, |_| false, 9_000);
        assert!(f.paused);
        assert_eq!(f.steps[0].state, FleetStepState::Active);
    }

    #[test]
    fn a_start_in_progress_and_a_pause_are_never_written() {
        let mut f = fleet();
        f.steps[1].starting = true;
        f.steps[0].cohorte.as_mut().unwrap().pause = Some(StepPause::Requested);
        let mut rec = json!({});
        write_record(&mut rec, None, None, Some(&f));
        assert_eq!(parse_record(&rec).2.unwrap(), fleet());
        // On the wire, the pause shows.
        let wire = super::super::fleet::state_of("o", &f, None, (0, false));
        let wire = serde_json::to_value(wire).unwrap();
        assert_eq!(wire["steps"][0]["cohorte"]["pause"], "requested");
    }

    /// The JSON is what v0.105.0 wrote: it loads whole, and is written back as it was.
    #[test]
    fn a_fleet_saved_before_ticket_steps_loads_and_saves_unchanged() {
        let rec = json!({"orchestrator": {"scope": ["p1"]}, "fleet": {
            "config": {
                "goal": "g", "scope": ["p1"],
                "limits": {"maxParallel": 4, "maxSessions": 8, "tokenBudget": 3_000_000},
                "childDefaults": {"permissionMode": "auto", "worktree": true, "allowGit": false},
                "askBeforeSpawning": true
            },
            "paused": false,
            "steps": [{
                "key": "r1:1", "requestId": "r1", "index": 1,
                "step": {
                    "name": "a", "task": "t", "projectId": "p1", "projectName": "orbit",
                    "modelId": "m", "modelLabel": "M", "permissionMode": "auto",
                    "worktree": false, "after": []
                },
                "state": "done", "sessionId": "c1", "afterKeys": [], "endedAt": 5
            }]
        }});
        let (_, marker, fleet) = parse_record(&rec);
        let fleet = normalize_on_load(fleet.unwrap(), |_| false, 9_000);
        assert!(!fleet.steps[0].is_ticket() && fleet.steps[0].cohorte.is_none());
        let mut back = json!({});
        write_record(&mut back, None, marker.as_ref(), Some(&fleet));
        assert_eq!(back, rec);
    }
}

#[cfg(test)]
mod reserved_tests {
    use super::super::testutil::*;
    use super::*;

    const NOW: u64 = 9_000;

    #[test]
    fn a_reservation_that_never_became_a_child_fails_on_restart() {
        let f = normalize_on_load(
            PersistedFleet {
                config: config(),
                paused: false,
                steps: vec![step(1, FleetStepState::Active, None)],
            },
            |_| true, // even if every turn "survived", there is no child to ask about
            NOW,
        );
        assert_eq!(f.steps[0].state, FleetStepState::Failed);
        assert!(f.steps[0].error.is_some());
    }
}
