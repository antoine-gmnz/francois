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
    let s = reserve_now(&mut f, "r1:2", 0, false).unwrap();
    assert_eq!((s.index, s.state), (2, Active));
    assert_eq!(f.steps[1].state, Active);

    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Queued, None)]);
    f.config.limits.max_parallel = 1;
    let e = reserve_now(&mut f, "r1:2", 0, false).unwrap_err();
    assert_eq!(limit_of(&e), "parallel");
    assert_eq!(f.steps[1].state, Queued, "the step stays queued");
}

#[test]
fn start_now_is_refused_at_the_budget_and_parallel_is_named_first() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    let budget = f.config.limits.token_budget;
    let e = reserve_now(&mut f, "r1:1", budget, false).unwrap_err();
    assert_eq!(limit_of(&e), "budget");
    assert_eq!(f.steps[0].state, Queued);

    let mut f = fleet(vec![step(1, Active, Some("c")), step(2, Queued, None)]);
    f.config.limits.max_parallel = 1;
    let e = reserve_now(&mut f, "r1:2", budget, false).unwrap_err();
    assert_eq!(limit_of(&e), "parallel");
}

#[test]
fn start_now_works_while_paused() {
    let mut f = fleet(vec![step(1, Queued, None)]);
    f.paused = true;
    assert!(reserve_now(&mut f, "r1:1", 0, false).is_ok());
    assert!(f.paused, "starting one step never resumes the fleet");
}

#[test]
fn start_now_and_drop_refuse_a_step_that_is_not_queued() {
    for state in [Active, Done, Failed, Dropped] {
        let mut f = fleet(vec![step(1, state, Some("c"))]);
        let e = reserve_now(&mut f, "r1:1", 0, false).unwrap_err();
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
        reserve_now(&mut f, "nope", 0, false).unwrap_err().code,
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
    assert!(settle(&mut f, "c1", Outcome::Done, 100));
    assert!(settle(&mut f, "c2", Outcome::Failed("boom".into()), 100));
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
        assert!(!settle(&mut f, "c1", Outcome::Failed("later".into()), 100));
        assert!(!settle(&mut f, "c1", Outcome::Done, 100));
        assert_eq!(f.steps[0].state, state);
        assert!(f.steps[0].error.is_none());
    }
    let mut f = fleet(vec![step(1, Active, Some("c1"))]);
    assert!(!settle(&mut f, "stranger", Outcome::Done, 100));
    assert_eq!(f.steps[0].state, Active);
}

#[test]
fn removing_the_child_of_an_active_step_fails_it() {
    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Done, Some("c2"))]);
    assert!(child_removed(&mut f, "c1", 100));
    assert_eq!(f.steps[0].state, Failed);
    assert!(f.steps[0]
        .error
        .as_ref()
        .unwrap()
        .message
        .contains("removed"));
    assert!(!child_removed(&mut f, "c2", 100), "a done step stays done");
    assert_eq!(f.steps[1].state, Done);
}

#[test]
fn a_creation_error_fails_only_that_step() {
    let mut f = fleet(vec![step(1, Active, None), step(2, Active, None)]);
    let err = AppError::new(ErrorCode::WorktreeBranchInUse, "in use");
    assert!(fail(&mut f, "r1:1", err, 100));
    assert_eq!(states(&f), [Failed, Active]);
    assert_eq!(
        f.steps[0].error.as_ref().unwrap().code,
        ErrorCode::WorktreeBranchInUse
    );
    // Only an active step can fail this way.
    assert!(!fail(
        &mut f,
        "r1:1",
        AppError::new(ErrorCode::Internal, "x"),
        200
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

// ---- FR-14a: the end date ----

fn ended(f: &PersistedFleet) -> Vec<Option<u64>> {
    f.steps.iter().map(|s| s.ended_at).collect()
}

#[test]
fn a_step_is_dated_when_its_first_turn_ends_well_or_badly() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        step(2, Active, Some("c2")),
        step(3, Active, Some("c3")),
    ]);
    settle(&mut f, "c1", Outcome::Done, 1_000);
    settle(&mut f, "c2", Outcome::Failed("boom".into()), 2_000);
    assert_eq!(ended(&f), [Some(1_000), Some(2_000), None]);
}

#[test]
fn a_removed_child_and_a_creation_error_date_their_step() {
    let mut f = fleet(vec![step(1, Active, Some("c1")), step(2, Active, None)]);
    child_removed(&mut f, "c1", 3_000);
    let err = AppError::new(ErrorCode::WorktreeBranchInUse, "in use");
    fail(&mut f, "r1:2", err, 4_000);
    assert_eq!(ended(&f), [Some(3_000), Some(4_000)]);
}

#[test]
fn the_end_date_never_moves_once_the_session_resumes_or_goes() {
    let mut f = fleet(vec![
        step(1, Active, Some("c1")),
        step(2, Active, Some("c2")),
    ]);
    settle(&mut f, "c1", Outcome::Done, 1_000);
    settle(&mut f, "c2", Outcome::Failed("boom".into()), 1_000);
    for child in ["c1", "c2"] {
        assert!(!settle(&mut f, child, Outcome::Done, 9_000));
        assert!(!settle(&mut f, child, Outcome::Failed("x".into()), 9_000));
        assert!(!child_removed(&mut f, child, 9_000));
    }
    drop_step(&mut f, "r1:2").unwrap(); // clearing a failed step keeps its date
    assert_eq!(ended(&f), [Some(1_000), Some(1_000)]);
}

#[test]
fn a_step_that_has_not_ended_carries_no_date() {
    let mut f = fleet(vec![
        step(1, Queued, None),
        step(2, Queued, None),
        step(3, Queued, None),
    ]);
    f.config.limits.max_parallel = 2;
    reserve(&mut f, 0);
    attach_session(&mut f, "r1:1", "c1");
    revert_reserved(&mut f);
    drop_step(&mut f, "r1:3").unwrap();
    assert_eq!(states(&f), [Active, Queued, Dropped]);
    assert_eq!(ended(&f), [None, None, None]);
}
