//! jira-epic-cohorte FR-10 – FR-13 and the session-only transitions, on ticket steps.

use super::*;
use crate::orchestrator::fleet::state_of;
use crate::orchestrator::testutil::step;
use crate::orchestrator::ticket::testutil::{epic_config, ticket_step};
use crate::orchestrator::ticket::StepCohorte;
use FleetStepState::*;

fn fleet(max_parallel: u32, steps: Vec<FleetStep>) -> PersistedFleet {
    let mut config = epic_config();
    config.limits.max_parallel = max_parallel;
    PersistedFleet {
        config,
        paused: false,
        steps,
    }
}

fn said(index: u32, state: FleetStepState, cohorte: StepCohorte) -> FleetStep {
    let mut s = ticket_step(index, state, &format!("orb-{index}"));
    s.cohorte = Some(cohorte);
    s
}

/// In `backlog`, no feature: it only waits for a slot and its dependencies.
fn ready(index: u32) -> FleetStep {
    let backlog = StepCohorte {
        status: Some("backlog".into()),
        ..StepCohorte::default()
    };
    said(index, Queued, backlog)
}

fn held_by(index: u32, hold: TicketHold) -> FleetStep {
    let mut s = ready(index);
    s.cohorte.as_mut().unwrap().hold = Some(hold);
    s
}

/// Active at `phase`, $2 spent.
fn at(index: u32, phase: &str, holds_slot: bool) -> FleetStep {
    let c = StepCohorte {
        phase: Some(phase.into()),
        holds_slot,
        cost_usd: 2.0,
        ..StepCohorte::default()
    };
    said(index, Active, c)
}

fn after(mut s: FleetStep, keys: &[&str]) -> FleetStep {
    s.after_keys = keys.iter().map(|k| (*k).to_string()).collect();
    s
}

fn started(f: &mut PersistedFleet) -> Vec<u32> {
    reserve_tickets(f).iter().map(|s| s.index).collect()
}

fn refused(f: &mut PersistedFleet, key: &str) -> (ErrorCode, serde_json::Value) {
    let before = f.clone();
    let e = reserve_now(f, key, 0, false).unwrap_err();
    assert_eq!(*f, before, "a refusal changes nothing");
    (e.code, e.detail.unwrap_or_default())
}

#[test]
fn three_open_prs_let_a_fourth_ticket_start() {
    let open = |i| at(i, "pr", false);
    let mut f = fleet(1, vec![open(1), open(2), open(3), ready(4), ready(5)]);
    let meters = |f: &PersistedFleet| state_of("o", f, None, (0, false)).meters;
    assert_eq!((meters(&f).active, meters(&f).sessions), (0, 5));
    assert_eq!(started(&mut f), [4]);
    // Reserved, not active: cohorte has no feature yet. The slot is taken.
    assert_eq!(f.steps[3].state, Queued);
    assert_eq!(meters(&f).active, 1);
    assert!(
        started(&mut f).is_empty(),
        "never twice, and no slot is left"
    );
    release_start(&mut f, "r1:4");
    assert_eq!(meters(&f).active, 0);
}

#[test]
fn a_ticket_at_work_holds_its_slot() {
    let mut f = fleet(2, vec![at(1, "cp2", true), ready(2), ready(3)]);
    assert_eq!(started(&mut f), [2]);
}

#[test]
fn a_dependent_ticket_waits_for_the_merge() {
    let mut f = fleet(4, vec![at(1, "pr", false), after(ready(2), &["r1:1"])]);
    assert!(started(&mut f).is_empty(), "an open PR is not a merge");
    for state in [Failed, Dropped] {
        f.steps[0].state = state;
        assert!(started(&mut f).is_empty(), "{state:?}");
    }
    f.steps[0].state = Done;
    assert_eq!(started(&mut f), [2]);
}

#[test]
fn an_unknown_dependency_is_not_merged() {
    let mut f = fleet(4, vec![after(ready(1), &["gone:9"])]);
    assert!(started(&mut f).is_empty());
}

#[test]
fn a_ticket_starts_only_from_a_backlog_without_a_feature() {
    let mut unfiled = ready(1);
    unfiled.step.ticket.as_mut().unwrap().cohorte_id = None;
    let mut unread = ready(1);
    unread.cohorte = None;
    let mut unknown_phase = ready(1);
    unknown_phase.cohorte.as_mut().unwrap().phase = Some("reticulating".into());
    for (s, word) in [
        (unfiled, "notFiled"),
        (unread, "cohorteUnavailable"),
        (unknown_phase, "cohorteUnavailable"),
        (held_by(1, TicketHold::Cp0), "cp0"),
        (held_by(1, TicketHold::CohorteMissing), "cohorteMissing"),
    ] {
        let mut f = fleet(4, vec![s]);
        assert!(started(&mut f).is_empty(), "{word}");
        let (code, detail) = refused(&mut f, "r1:1");
        assert_eq!(code, ErrorCode::OrchStepHeld, "{word}");
        assert_eq!(detail["hold"], word);
    }
    // A failed fetch or take: the queue leaves it alone, *Start now* tries again (FR-19).
    for hold in [TicketHold::FetchFailed, TicketHold::TakeFailed] {
        let mut f = fleet(4, vec![held_by(1, hold)]);
        assert!(started(&mut f).is_empty());
        assert!(reserve_now(&mut f, "r1:1", 0, false).unwrap().starting);
    }
}

#[test]
fn the_cost_limit_stops_every_start_and_nothing_that_runs() {
    let mut dropped = at(3, "cp2", false);
    dropped.state = Dropped;
    let mut f = fleet(
        4,
        vec![at(1, "pr", false), at(2, "cp2", true), dropped, ready(4)],
    );
    assert_eq!(cost_usd(&f), 4.0, "a dropped step does not count");
    f.config.limits.cost_budget_usd = Some(4.0);
    assert!(started(&mut f).is_empty());
    let (code, detail) = refused(&mut f, "r1:4");
    assert_eq!(code, ErrorCode::OrchLimitReached);
    assert_eq!(detail["limit"], "cost");
    assert_eq!((f.steps[0].state, f.steps[1].state), (Active, Active));
    f.config.limits.cost_budget_usd = Some(4.01);
    assert_eq!(started(&mut f), [4]);
    release_start(&mut f, "r1:4");
    f.config.limits.cost_budget_usd = None; // off
    assert_eq!(started(&mut f), [4]);
}

#[test]
fn the_meters_carry_the_cost_of_an_epic_only() {
    let mut f = fleet(4, vec![at(1, "cp2", true), at(2, "pr", false)]);
    f.config.limits.cost_budget_usd = Some(25.0);
    let m = state_of("o", &f, None, (0, false)).meters;
    assert_eq!((m.cost_usd, m.cost_budget_usd), (Some(4.0), Some(25.0)));
    f.config = crate::orchestrator::testutil::config();
    let j = serde_json::to_value(state_of("o", &f, None, (0, false)).meters).unwrap();
    assert!(j.get("costUsd").is_none() && j.get("costBudgetUsd").is_none());
}

#[test]
fn the_token_budget_does_not_hold_an_epics_queue() {
    let mut f = fleet(4, vec![ready(1)]);
    f.config.limits.token_budget = 0;
    assert_eq!(started(&mut f), [1]);
    release_start(&mut f, "r1:1");
    assert!(
        reserve_now(&mut f, "r1:1", u64::MAX, false)
            .unwrap()
            .starting
    );
}

#[test]
fn a_paused_fleet_starts_no_ticket_but_start_now_does() {
    let mut f = fleet(4, vec![ready(1)]);
    f.paused = true;
    assert!(started(&mut f).is_empty());
    assert!(reserve_now(&mut f, "r1:1", 0, false).unwrap().starting);
    assert_eq!(refused(&mut f, "r1:1").0, ErrorCode::OrchStepNotQueued);
}

#[test]
fn start_now_says_parallel_before_cost_and_refuses_an_unmerged_dependency() {
    let mut f = fleet(1, vec![at(1, "cp2", true), after(ready(2), &["r1:1"])]);
    f.config.limits.cost_budget_usd = Some(1.0);
    assert_eq!(refused(&mut f, "r1:2").1["limit"], "parallel");
    f.config.limits.max_parallel = 2;
    assert_eq!(refused(&mut f, "r1:2").1["limit"], "cost");
    f.config.limits.cost_budget_usd = None;
    let (code, detail) = refused(&mut f, "r1:2");
    assert_eq!(code, ErrorCode::OrchStepHeld);
    assert_eq!(detail["hold"], "unmergedDependency");
}

/// The pump creates a session for what `reserve` returns: a ticket never comes out of it.
#[test]
fn the_session_queue_never_reserves_a_ticket() {
    let mut f = fleet(4, vec![ready(1), step(2, Queued, None)]);
    let keys: Vec<_> = reserve(&mut f, 0).into_iter().map(|s| s.index).collect();
    assert_eq!(keys, [2]);
    assert_eq!(started(&mut f), [1]);
}

#[test]
fn a_host_moves_nothing_by_its_turns_or_its_removal() {
    let mut host = at(1, "autopilot", true);
    host.session_id = Some("h".into());
    let mut f = fleet(4, vec![host]);
    let before = f.clone();
    assert!(!settle(&mut f, "h", Outcome::Done, 1));
    assert!(!settle(&mut f, "h", Outcome::Failed("x".into()), 1));
    assert!(!child_removed(&mut f, "h", 1));
    assert_eq!(f, before);
}

#[test]
fn stop_all_does_not_queue_again_a_ticket_at_work_without_a_host() {
    let mut f = fleet(4, vec![at(1, "autopilot", true), step(2, Active, None)]);
    assert_eq!(revert_reserved(&mut f), 1);
    assert_eq!((f.steps[0].state, f.steps[1].state), (Active, Queued));
}

/// jira-epic-cohorte FR-50, second step: a start whose `take` was not sent is taken back.
#[test]
fn stop_all_takes_back_a_ticket_start_whose_take_was_not_sent() {
    let mut f = fleet(4, vec![ready(1), ready(2)]);
    assert_eq!(started(&mut f), [1, 2]);
    assert_eq!(revert_reserved(&mut f), 2);
    assert!(f.steps.iter().all(|s| !s.starting && s.state == Queued));
    assert_eq!(slots_used(&f), 0, "no slot is held by a start given up");
}

/// FR-13: the one guard every start of a ticket step goes through.
#[test]
fn a_ticket_may_start_only_below_the_cost_limit() {
    let mut f = fleet(4, vec![at(1, "pr", false), ready(2)]);
    assert!(ticket_start_allowed(&f).is_ok(), "no limit");
    f.config.limits.cost_budget_usd = Some(2.0);
    let e = ticket_start_allowed(&f).unwrap_err();
    assert_eq!(e.code, ErrorCode::OrchLimitReached);
    assert_eq!(e.detail.unwrap()["limit"], "cost");
    f.config.limits.cost_budget_usd = Some(2.5);
    assert!(ticket_start_allowed(&f).is_ok());
}

#[test]
fn removing_a_host_never_fails_its_step_and_marks_it_removed() {
    let mut hosted = at(1, "autopilot", true);
    hosted.session_id = Some("host".into());
    let mut child = step(2, Active, Some("host2"));
    child.after_keys = vec![];
    let mut f = fleet(2, vec![hosted, child]);
    assert!(host_removed(&mut f, "host"));
    assert_eq!(f.steps[0].state, Active, "the step goes on");
    assert_eq!(f.steps[0].session_id, None);
    assert!(f.steps[0].step.ticket.as_ref().unwrap().host_removed);
    assert!(!host_removed(&mut f, "host"), "once");
    assert!(
        !host_removed(&mut f, "host2"),
        "a session step's child is child_removed's business"
    );
    assert_eq!(f.steps[1].session_id.as_deref(), Some("host2"));
}

#[test]
fn only_a_ready_ticket_is_startable() {
    assert!(startable(&ready(1)));
    assert!(!startable(&held_by(1, TicketHold::FetchFailed)));
    assert!(!startable(&at(1, "framing", true)));
    assert!(!startable(&step(1, Queued, None)));
    let mut unfiled = ready(1);
    unfiled.step.ticket.as_mut().unwrap().cohorte_id = None;
    assert!(!startable(&unfiled));
}

fn unmerged() -> PersistedFleet {
    fleet(
        3,
        vec![
            at(1, "cp2", true),
            at(3, "pr", false),
            after(ready(2), &["r1:1", "r1:3"]),
        ],
    )
}

fn without(f: &PersistedFleet) -> Option<Vec<String>> {
    f.steps[2]
        .step
        .ticket
        .as_ref()
        .unwrap()
        .started_without
        .clone()
}

#[test]
fn an_unmerged_start_is_refused_without_the_acknowledgement() {
    let mut f = unmerged();
    assert_eq!(refused(&mut f, "r1:2").1["hold"], "unmergedDependency");
    assert_eq!(without(&f), None);
}

#[test]
fn the_acknowledgement_starts_it_and_records_what_was_not_merged() {
    let mut f = unmerged();
    f.steps[1].state = Done; // r1:3 is merged: only r1:1 is recorded
    let s = reserve_now(&mut f, "r1:2", 0, true).unwrap();
    assert!(s.starting);
    assert_eq!(without(&f), Some(vec!["r1:1".to_string()]));
    // The step handed back carries it too.
    assert_eq!(
        s.step.ticket.unwrap().started_without,
        Some(vec!["r1:1".to_string()])
    );
}

#[test]
fn the_acknowledgement_merges_with_an_earlier_record_without_duplicates() {
    let mut f = unmerged();
    f.steps[2].step.ticket.as_mut().unwrap().started_without = Some(vec!["r1:1".into()]);
    reserve_now(&mut f, "r1:2", 0, true).unwrap();
    assert_eq!(
        without(&f),
        Some(vec!["r1:1".to_string(), "r1:3".to_string()])
    );
}

#[test]
fn the_acknowledgement_does_not_lift_slots_cost_or_holds() {
    let mut f = unmerged();
    f.config.limits.max_parallel = 1;
    let before = f.clone();
    assert_eq!(
        reserve_now(&mut f, "r1:2", 0, true)
            .unwrap_err()
            .detail
            .unwrap()["limit"],
        "parallel"
    );
    f.config.limits.max_parallel = 3;
    f.config.limits.cost_budget_usd = Some(1.0);
    assert_eq!(
        reserve_now(&mut f, "r1:2", 0, true)
            .unwrap_err()
            .detail
            .unwrap()["limit"],
        "cost"
    );
    f.config.limits.cost_budget_usd = None;
    f.steps[2].cohorte.as_mut().unwrap().hold = Some(TicketHold::Cp0);
    assert_eq!(
        reserve_now(&mut f, "r1:2", 0, true).unwrap_err().code,
        ErrorCode::OrchStepHeld
    );
    assert_eq!(without(&f), None);
    assert_eq!(f.steps[0], before.steps[0]);
}

#[test]
fn a_session_step_ignores_the_acknowledgement() {
    let mut f = fleet(2, vec![step(1, Queued, None)]);
    assert!(reserve_now(&mut f, "r1:1", 0, true).is_ok());
}
