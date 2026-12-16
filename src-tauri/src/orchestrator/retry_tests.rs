use super::*;
use crate::orchestrator::ticket::testutil::{epic_config, ticket_step};
use crate::orchestrator::ticket::StepCohorte;
use FleetStepState::*;

fn failed(index: u32, phase: Option<&str>) -> FleetStep {
    let mut s = ticket_step(index, Failed, &format!("orb-{index}"));
    s.cohorte = Some(StepCohorte {
        phase: phase.map(str::to_string),
        cost_usd: 2.0,
        ..StepCohorte::default()
    });
    s
}

fn active(index: u32) -> FleetStep {
    let mut s = ticket_step(index, Active, &format!("orb-{index}"));
    s.cohorte = Some(StepCohorte {
        phase: Some("cp2".into()),
        holds_slot: true,
        ..StepCohorte::default()
    });
    s
}

fn fleet(max: u32, steps: Vec<FleetStep>) -> PersistedFleet {
    let mut config = epic_config();
    config.limits.max_parallel = max;
    PersistedFleet {
        config,
        paused: false,
        steps,
    }
}

fn code(f: &mut PersistedFleet) -> (ErrorCode, serde_json::Value) {
    let e = reserve_retry(f, "r1:1").unwrap_err();
    (e.code, e.detail.unwrap_or_default())
}

#[test]
fn a_failed_feature_is_reserved_and_holds_a_slot() {
    let mut f = fleet(1, vec![failed(1, Some("failed"))]);
    assert_eq!(crate::orchestrator::queue::slots_used(&f), 0);
    assert!(reserve_retry(&mut f, "r1:1").unwrap().starting);
    assert_eq!(crate::orchestrator::queue::slots_used(&f), 1);
    // A second Retry while it is sent.
    assert_eq!(code(&mut f).0, ErrorCode::OrchStepNotFailed);
}

#[test]
fn abandoned_rejected_unfiled_and_other_states_have_no_retry() {
    for s in [failed(1, Some("abandoned")), failed(1, None), active(1)] {
        assert_eq!(code(&mut fleet(2, vec![s])).0, ErrorCode::OrchStepNotFailed);
    }
    let mut unfiled = failed(1, Some("failed"));
    unfiled.step.ticket.as_mut().unwrap().cohorte_id = None;
    assert_eq!(
        code(&mut fleet(2, vec![unfiled])).0,
        ErrorCode::OrchStepNotFailed
    );
    assert_eq!(code(&mut fleet(2, vec![])).0, ErrorCode::OrchStepNotFailed);
}

#[test]
fn parallel_is_said_before_cost_and_a_refusal_changes_nothing() {
    let mut f = fleet(1, vec![failed(1, Some("failed")), active(2)]);
    f.config.limits.cost_budget_usd = Some(1.0);
    let before = f.clone();
    assert_eq!(code(&mut f).1["limit"], "parallel");
    f.config.limits.max_parallel = 2;
    assert_eq!(code(&mut f).1["limit"], "cost");
    f.config.limits.max_parallel = 1;
    assert_eq!(f.steps, before.steps);
}

#[test]
fn a_pause_does_not_stop_it() {
    let mut f = fleet(1, vec![failed(1, Some("failed"))]);
    f.paused = true;
    assert!(reserve_retry(&mut f, "r1:1").is_ok());
}
