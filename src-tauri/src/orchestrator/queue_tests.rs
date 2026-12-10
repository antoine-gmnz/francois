use super::*;
use crate::ipc::ErrorCode;
use crate::orchestrator::persist::PersistedFleet;
use crate::orchestrator::testutil::{config, step};
use FleetStepState::*;

fn fleet(steps: Vec<FleetStep>) -> PersistedFleet {
    PersistedFleet {
        config: config(), // maxParallel 4, budget 3_000_000
        paused: false,
        steps,
    }
}

fn after(mut s: FleetStep, keys: &[&str]) -> FleetStep {
    s.after_keys = keys.iter().map(|k| (*k).to_string()).collect();
    s
}

fn states(f: &PersistedFleet) -> Vec<FleetStepState> {
    f.steps.iter().map(|s| s.state).collect()
}

fn limit_of(e: &AppError) -> String {
    assert_eq!(e.code, ErrorCode::OrchLimitReached);
    e.detail.as_ref().unwrap()["limit"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn queued_steps_start_in_plan_order_up_to_max_parallel() {
    let mut f = fleet((1..=6).map(|i| step(i, Queued, None)).collect());
    f.config.limits.max_parallel = 2;
    let started = reserve(&mut f, 0);
    assert_eq!(
        started.iter().map(|s| s.index).collect::<Vec<_>>(),
        vec![1, 2]
    );
    assert!(started.iter().all(|s| s.state == Active));
    assert_eq!(states(&f), [Active, Active, Queued, Queued, Queued, Queued]);
    // The slots are taken (reserved): a second pass starts nothing.
    assert!(reserve(&mut f, 0).is_empty());
}

#[test]
fn already_active_steps_use_up_slots() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        step(2, Queued, None),
        step(3, Queued, None),
    ]);
    f.config.limits.max_parallel = 2;
    let started = reserve(&mut f, 0);
    assert_eq!(started.len(), 1);
    assert_eq!(started[0].index, 2);
}

#[test]
fn a_step_waits_until_every_after_is_done() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        step(2, Done, Some("c2")),
        after(step(3, Queued, None), &["r1:1", "r1:2"]),
        after(step(4, Queued, None), &["r1:2"]),
    ]);
    let started = reserve(&mut f, 0);
    assert_eq!(started.iter().map(|s| s.index).collect::<Vec<_>>(), vec![4]);
    f.steps[0].state = Done;
    let started = reserve(&mut f, 0);
    assert_eq!(started.iter().map(|s| s.index).collect::<Vec<_>>(), vec![3]);
}

#[test]
fn a_failed_or_dropped_dependency_leaves_dependents_queued() {
    for dead in [Failed, Dropped] {
        let mut f = fleet(vec![
            step(1, dead, None),
            after(step(2, Queued, None), &["r1:1"]),
        ]);
        assert!(reserve(&mut f, 0).is_empty());
        assert_eq!(f.steps[1].state, Queued, "never auto-dropped");
    }
}

#[test]
fn a_dangling_after_key_is_not_done() {
    let mut f = fleet(vec![after(step(1, Queued, None), &["gone:9"])]);
    assert!(reserve(&mut f, 0).is_empty());
}

#[test]
fn a_paused_fleet_starts_nothing() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    f.paused = true;
    assert!(reserve(&mut f, 0).is_empty());
    f.paused = false;
    assert_eq!(reserve(&mut f, 0).len(), 1);
}

#[test]
fn a_reached_budget_starts_nothing_and_stops_nothing() {
    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Queued, None)]);
    let budget = f.config.limits.token_budget;
    assert!(reserve(&mut f, budget - 1).len() == 1);
    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Queued, None)]);
    assert!(
        reserve(&mut f, budget).is_empty(),
        "reached = used >= budget"
    );
    assert_eq!(
        states(&f),
        [Active, Queued],
        "the running child is left alone"
    );
}

#[test]
fn reserving_never_touches_the_error_or_session_id() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    let s = &reserve(&mut f, 0)[0];
    assert!(s.session_id.is_none() && s.error.is_none());
}

#[test]
fn start_now_ignores_after_but_not_the_parallel_limit() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        after(step(2, Queued, None), &["r1:1"]),
    ]);
    let s = reserve_now(&mut f, "r1:2", 0).unwrap();
    assert_eq!((s.index, s.state), (2, Active));
    assert_eq!(f.steps[1].state, Active);

    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Queued, None)]);
    f.config.limits.max_parallel = 1;
    let e = reserve_now(&mut f, "r1:2", 0).unwrap_err();
    assert_eq!(limit_of(&e), "parallel");
    assert_eq!(f.steps[1].state, Queued, "the step stays queued");
}

#[test]
fn start_now_is_refused_at_the_budget_and_parallel_is_named_first() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    let budget = f.config.limits.token_budget;
    let e = reserve_now(&mut f, "r1:1", budget).unwrap_err();
    assert_eq!(limit_of(&e), "budget");
    assert_eq!(f.steps[0].state, Queued);

    let mut f = fleet(vec![step(1, Active, Some("c")), step(2, Queued, None)]);
    f.config.limits.max_parallel = 1;
    let e = reserve_now(&mut f, "r1:2", budget).unwrap_err();
    assert_eq!(limit_of(&e), "parallel");
}

#[test]
fn start_now_works_while_paused() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    f.paused = true;
    assert!(reserve_now(&mut f, "r1:1", 0).is_ok());
    assert!(f.paused, "starting one step never resumes the fleet");
}

#[test]
fn start_now_and_drop_refuse_a_step_that_is_not_queued() {
    for state in [Active, Done, Failed, Dropped] {
        let mut f = fleet(vec![step(1, state, Some("c"))]);
        let e = reserve_now(&mut f, "r1:1", 0).unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchStepNotQueued, "{state:?}");
        if state == Failed {
            continue; // a failed step may be dropped (§10.11)
        }
        let e = drop_step(&mut f, "r1:1").unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchStepNotQueued, "{state:?}");
        assert_eq!(f.steps[0].state, state);
    }
    let mut f = fleet(vec![]);
    assert_eq!(
        reserve_now(&mut f, "nope", 0).unwrap_err().code,
        ErrorCode::OrchStepNotQueued
    );
    assert_eq!(
        drop_step(&mut f, "nope").unwrap_err().code,
        ErrorCode::OrchStepNotQueued
    );
}

#[test]
fn drop_clears_a_failed_step_and_keeps_its_dependents_queued() {
    let mut f = fleet(vec![step(1, Failed, Some("c")), step(2, Queued, None)]);
    f.steps[1].after_keys = vec!["r1:1".into()];
    drop_step(&mut f, "r1:1").unwrap();
    assert_eq!(states(&f), [Dropped, Queued]);
    assert_eq!(
        f.steps[0].session_id.as_deref(),
        Some("c"),
        "the child is kept"
    );
}

#[test]
fn drop_marks_a_queued_step_dropped() {
    let mut f = fleet(vec![step(1, Queued, None), step(2, Queued, None)]);
    drop_step(&mut f, "r1:1").unwrap();
    assert_eq!(states(&f), [Dropped, Queued]);
}

#[test]
fn the_first_turn_settling_makes_the_step_done_or_failed() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        step(2, Active, Some("c2")),
    ]);
    assert!(settle(&mut f, "c1", Outcome::Done));
    assert!(settle(&mut f, "c2", Outcome::Failed("boom".into())));
    assert_eq!(states(&f), [Done, Failed]);
    let e = f.steps[1].error.as_ref().unwrap();
    assert_eq!(e.code, ErrorCode::Internal);
    assert!(e.message.contains("boom"));
    assert!(f.steps[0].error.is_none());
}

#[test]
fn later_turns_are_inert() {
    for state in [Done, Failed, Queued, Dropped] {
        let mut f = fleet(vec![step(1, state, Some("c1"))]);
        assert!(!settle(&mut f, "c1", Outcome::Failed("later".into())));
        assert!(!settle(&mut f, "c1", Outcome::Done));
        assert_eq!(f.steps[0].state, state);
        assert!(f.steps[0].error.is_none());
    }
    let mut f = fleet(vec![step(1, Active, Some("c1"))]);
    assert!(!settle(&mut f, "stranger", Outcome::Done));
    assert_eq!(f.steps[0].state, Active);
}

#[test]
fn removing_the_child_of_an_active_step_fails_it() {
    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Done, Some("c2"))]);
    assert!(child_removed(&mut f, "c1"));
    assert_eq!(f.steps[0].state, Failed);
    assert!(f.steps[0]
        .error
        .as_ref()
        .unwrap()
        .message
        .contains("removed"));
    assert!(!child_removed(&mut f, "c2"), "a done step stays done");
    assert_eq!(f.steps[1].state, Done);
}

#[test]
fn a_creation_error_fails_only_that_step() {
    let mut f = fleet(vec![step(1, Active, None), step(2, Active, None)]);
    let err = AppError::new(ErrorCode::WorktreeBranchInUse, "in use");
    assert!(fail(&mut f, "r1:1", err));
    assert_eq!(states(&f), [Failed, Active]);
    assert_eq!(
        f.steps[0].error.as_ref().unwrap().code,
        ErrorCode::WorktreeBranchInUse
    );
    // Only an active step can fail this way.
    assert!(!fail(
        &mut f,
        "r1:1",
        AppError::new(ErrorCode::Internal, "x")
    ));
}

#[test]
fn attach_records_the_child_on_an_active_step_only() {
    let mut f = fleet(vec![step(1, Active, None), step(2, Queued, None)]);
    assert!(attach_session(&mut f, "r1:1", "kid"));
    assert_eq!(f.steps[0].session_id.as_deref(), Some("kid"));
    assert!(!attach_session(&mut f, "r1:2", "kid"));
    assert!(f.steps[1].session_id.is_none());
}

#[test]
fn reverting_reservations_requeues_only_active_steps_with_no_child_yet() {
    let mut f = fleet(vec![
        step(1, Active, None),
        step(2, Active, Some("c2")),
        step(3, Queued, None),
        step(4, Done, Some("c4")),
        step(5, Failed, None),
    ]);
    assert_eq!(revert_reserved(&mut f), 1);
    assert_eq!(states(&f), [Queued, Active, Queued, Done, Failed]);
    assert_eq!(revert_reserved(&mut f), 0);
}
