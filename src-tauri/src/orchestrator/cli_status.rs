//! jira-epic-cohorte FR-31 (EP-5): what `francois session status` and `francois sessions` say of a
//! ticket step — read only, from the fleet the core already keeps. No verb writes to cohorte.
//!
//! A host is found by the step that names it (`FleetStep.session_id`), not by its `parentId`: an
//! adopted host has none (FR-21).

use super::{FleetStep, FleetStepState};
use serde_json::{json, Value};

fn phase(step: &FleetStep) -> Value {
    step.cohorte
        .as_ref()
        .and_then(|c| c.phase.clone())
        .map_or(Value::Null, Value::String)
}

/// `SessionStatusResult.cohorte` of the session `session_id`, when it hosts a ticket step of
/// `steps`: `{ key, cohorteId, phase, step }`.
pub(crate) fn host_status(steps: &[FleetStep], session_id: &str) -> Option<Value> {
    let step = steps
        .iter()
        .filter(|s| s.state != FleetStepState::Dropped)
        .find(|s| s.is_ticket() && s.session_id.as_deref() == Some(session_id))?;
    let ticket = step.step.ticket.as_ref()?;
    Some(json!({
        "key": ticket.ticket.key,
        "cohorteId": ticket.cohorte_id.clone().unwrap_or_default(),
        "phase": phase(step),
        "step": step.state,
    }))
}

/// `SessionStatusResult.epic` of an epic's orchestrator: one line per step, queued ones included
/// (dropped ones are not steps any more). `after` names tickets, not step keys.
pub(crate) fn epic_status(steps: &[FleetStep]) -> Vec<Value> {
    let key_of = |step_key: &str| {
        steps
            .iter()
            .find(|s| s.key == step_key)
            .and_then(|s| s.step.ticket.as_ref())
            .map(|t| t.ticket.key.clone())
    };
    steps
        .iter()
        .filter(|s| s.state != FleetStepState::Dropped)
        .filter_map(|s| {
            let ticket = s.step.ticket.as_ref()?;
            let after: Vec<String> = s.after_keys.iter().filter_map(|k| key_of(k)).collect();
            let mut line = json!({
                "key": ticket.ticket.key,
                "name": s.step.name,
                "step": s.state,
                "phase": phase(s),
                "after": after,
            });
            if let Some(hold) = s.cohorte.as_ref().and_then(|c| c.hold) {
                line["hold"] = json!(hold);
            }
            Some(line)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::step;
    use crate::orchestrator::ticket::testutil::ticket_step;
    use crate::orchestrator::ticket::{StepCohorte, TicketHold};

    fn fleet() -> Vec<FleetStep> {
        let mut active = ticket_step(1, FleetStepState::Active, "orb-1-retry");
        active.session_id = Some("host-1".into());
        active.cohorte = Some(StepCohorte {
            phase: Some("cp2".into()),
            ..StepCohorte::default()
        });
        let mut queued = ticket_step(2, FleetStepState::Queued, "orb-2-cap");
        queued.after_keys = vec!["r1:1".into()];
        queued.cohorte = Some(StepCohorte {
            hold: Some(TicketHold::Cp0),
            ..StepCohorte::default()
        });
        let mut dropped = ticket_step(3, FleetStepState::Dropped, "orb-3");
        dropped.session_id = Some("host-3".into());
        vec![
            active,
            queued,
            dropped,
            step(4, FleetStepState::Active, Some("plain")),
        ]
    }

    #[test]
    fn a_host_reads_its_tickets_stage() {
        let steps = fleet();
        assert_eq!(
            host_status(&steps, "host-1").unwrap(),
            json!({ "key": "ORB-1", "cohorteId": "orb-1-retry", "phase": "cp2", "step": "active" })
        );
        assert!(host_status(&steps, "plain").is_none(), "a session step");
        assert!(host_status(&steps, "host-3").is_none(), "a dropped step");
        assert!(host_status(&steps, "nobody").is_none());
    }

    #[test]
    fn an_epic_lists_every_step_with_its_dependencies_by_key() {
        let lines = epic_status(&fleet());
        assert_eq!(lines.len(), 2);
        assert_eq!(
            lines[1],
            json!({
                "key": "ORB-2", "name": "s2", "step": "queued", "phase": null,
                "after": ["ORB-1"], "hold": "cp0",
            })
        );
        assert_eq!(lines[0]["phase"], "cp2");
        assert!(lines[0].get("hold").is_none());
    }
}
