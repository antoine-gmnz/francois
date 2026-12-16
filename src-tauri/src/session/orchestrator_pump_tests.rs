//! orchestrator FR-12..FR-18, FR-25 against the engine: the reserve / settle /
//! remove transitions the pump and the commands are built from. (The I/O
//! halves — creating the child, sending the task — need an `AppHandle`.)
use super::orchestrator_pump::*;
use super::testutil::{test_engine_with, test_session};
use super::*;
use crate::ipc::ErrorCode;
use crate::orchestrator::testutil::{config, step};
use crate::orchestrator::{FleetStepState, OrchestratorMarker};
use FleetStepState::*;

fn orchestrator(steps: Vec<crate::orchestrator::FleetStep>) -> Session {
    let mut s = test_session().into_orchestrator(
        OrchestratorMarker {
            scope: config().scope,
            epic: None,
        },
        config(),
    );
    s.id = "o".into();
    s.fleet.as_mut().unwrap().steps = steps;
    s
}

fn child(id: &str, status: &str) -> Session {
    let mut s = test_session();
    s.id = id.into();
    s.status = status.into();
    s.parent_id = Some("o".into());
    s
}

fn engine(steps: Vec<crate::orchestrator::FleetStep>, kids: Vec<Session>) -> Engine {
    let e = test_engine_with(orchestrator(steps));
    {
        let mut map = e.sessions_guard();
        for k in kids {
            map.insert(k.id.clone(), k);
        }
    }
    e
}

fn states(e: &Engine) -> Vec<FleetStepState> {
    e.with_session("o", |s| {
        s.fleet
            .as_ref()
            .unwrap()
            .steps
            .iter()
            .map(|x| x.state)
            .collect()
    })
    .unwrap()
}

fn with_tokens(mut s: Session, input: Option<u64>, output: Option<u64>) -> Session {
    s.metrics = Some(crate::session::events::RuntimeMetrics {
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: None,
        cache_write_tokens: None,
        context_tokens: None,
        context_window: None,
        context_basis: "unknown".into(),
        cost_usd: None,
        cost_basis: "unknown".into(),
        measured_at: 1,
        stale: false,
        by_model: Vec::new(),
    });
    s
}

#[test]
fn reserving_marks_the_steps_active_under_the_session_lock() {
    let e = engine((1..=6).map(|i| step(i, Queued, None)).collect(), vec![]);
    let first = e.reserve_starts("o").unwrap();
    assert_eq!(first.len(), 4, "maxParallel is 4");
    assert_eq!(states(&e)[..4], [Active; 4]);
    // A second trigger finds the slots taken: no double start.
    assert!(e.reserve_starts("o").unwrap().is_empty());
}

#[test]
fn the_budget_is_the_sum_of_the_childrens_input_and_output_tokens() {
    let mut cfg_budget = 100_000;
    let e = engine(
        vec![step(1, Queued, None)],
        vec![with_tokens(
            child("c", "running"),
            Some(60_000),
            Some(40_000),
        )],
    );
    e.with_session_mut("o", |s| {
        s.fleet.as_mut().unwrap().config.limits.token_budget = cfg_budget;
    });
    assert!(e.reserve_starts("o").unwrap().is_empty(), "reached");
    assert_eq!(states(&e), [Queued]);
    cfg_budget += 1;
    e.with_session_mut("o", |s| {
        s.fleet.as_mut().unwrap().config.limits.token_budget = cfg_budget;
    });
    assert_eq!(e.reserve_starts("o").unwrap().len(), 1);
}

#[test]
fn reserving_refuses_a_plain_or_unknown_session() {
    let e = test_engine_with(test_session());
    assert_eq!(
        e.reserve_starts("s1").unwrap_err().code,
        ErrorCode::OrchNotOrchestrator
    );
    assert_eq!(
        e.reserve_starts("nope").unwrap_err().code,
        ErrorCode::SessionNotFound
    );
}

#[test]
fn start_now_reserves_one_step_or_names_the_limit() {
    let e = engine(vec![step(1, Queued, None), step(2, Queued, None)], vec![]);
    let s = e.reserve_start_now("o", "r1:2", false).unwrap();
    assert_eq!(s.index, 2);
    assert_eq!(states(&e), [Queued, Active]);
    e.with_session_mut("o", |s| {
        s.fleet.as_mut().unwrap().config.limits.max_parallel = 1
    });
    let err = e.reserve_start_now("o", "r1:1", false).unwrap_err();
    assert_eq!(err.code, ErrorCode::OrchLimitReached);
    assert_eq!(err.detail.unwrap()["limit"], "parallel");
}

#[test]
fn a_settled_child_completes_its_step_only_while_it_is_active() {
    let e = engine(
        vec![step(1, Active, Some("c1")), step(2, Active, Some("c2"))],
        vec![child("c1", "idle"), child("c2", "error")],
    );
    assert_eq!(e.settle_child("c1").as_deref(), Some("o"));
    assert_eq!(e.settle_child("c2").as_deref(), Some("o"));
    assert_eq!(states(&e), [Done, Failed]);
    // FR-14: a later turn, whatever it ends in, changes nothing.
    e.with_session_mut("c1", |s| s.status = "error".into());
    assert_eq!(e.settle_child("c1"), None);
    assert_eq!(states(&e), [Done, Failed]);
}

#[test]
fn the_engine_dates_a_settled_step_once_and_a_resumed_child_leaves_it() {
    let e = engine(
        vec![step(1, Active, Some("c1")), step(2, Active, Some("c2"))],
        vec![child("c1", "idle"), child("c2", "running")],
    );
    let ended = |i: usize| {
        e.with_session("o", |s| s.fleet.as_ref().unwrap().steps[i].ended_at)
            .unwrap()
    };
    let before = now_ms();
    e.settle_child("c1");
    e.child_removed("o", "c2");
    for i in [0, 1] {
        let at = ended(i).expect("dated");
        assert!((before..=now_ms()).contains(&at), "epoch ms, now");
    }
    // Backdated, so a second stamp could not pass for the first.
    e.with_session_mut("o", |s| {
        s.fleet.as_mut().unwrap().steps[0].ended_at = Some(7)
    });
    e.with_session_mut("c1", |s| s.status = "running".into());
    e.settle_child("c1");
    e.with_session_mut("c1", |s| s.status = "idle".into());
    e.settle_child("c1");
    assert_eq!(ended(0), Some(7));
}

#[test]
fn a_child_still_in_flight_has_not_settled() {
    for busy in ["starting", "running", "awaiting_approval", "awaiting_input"] {
        let e = engine(vec![step(1, Active, Some("c1"))], vec![child("c1", busy)]);
        assert_eq!(e.settle_child("c1"), None, "{busy}");
        assert_eq!(states(&e), [Active]);
    }
}

#[test]
fn a_session_with_no_parent_or_a_plain_parent_settles_nothing() {
    let e = test_engine_with(test_session());
    assert_eq!(e.settle_child("s1"), None);
    let mut orphan = child("c9", "idle");
    orphan.parent_id = Some("gone".into());
    let e = engine(vec![], vec![orphan]);
    assert_eq!(e.settle_child("c9"), None);
}

#[test]
fn removing_a_child_fails_its_active_step() {
    let e = engine(
        vec![step(1, Active, Some("c1")), step(2, Done, Some("c2"))],
        vec![],
    );
    assert!(e.child_removed("o", "c1"));
    assert!(!e.child_removed("o", "c2"));
    assert_eq!(states(&e), [Failed, Done]);
}

#[test]
fn commands_mutate_the_fleet_and_refuse_wrong_targets() {
    let e = engine(
        vec![step(1, Queued, None), step(2, Active, Some("c"))],
        vec![],
    );
    e.drop_fleet_step("o", "r1:1").unwrap();
    assert_eq!(states(&e), [Dropped, Active]);
    assert_eq!(
        e.drop_fleet_step("o", "r1:2").unwrap_err().code,
        ErrorCode::OrchStepNotQueued
    );
    e.set_paused("o", true).unwrap();
    assert!(e
        .with_session("o", |s| s.fleet.as_ref().unwrap().paused)
        .unwrap());
    assert_eq!(
        e.set_paused("nope", true).unwrap_err().code,
        ErrorCode::SessionNotFound
    );
}

#[test]
fn lowering_a_limit_never_stops_anything_running() {
    let e = engine(
        (1..=3).map(|i| step(i, Active, Some("c"))).collect(),
        vec![],
    );
    let mut limits = config().limits;
    limits.max_parallel = 1;
    e.set_limits("o", limits.clone()).unwrap();
    assert_eq!(states(&e), [Active; 3]);
    assert_eq!(
        e.with_session("o", |s| s.fleet.as_ref().unwrap().config.limits.clone()),
        Some(limits)
    );
}

#[test]
fn busy_children_are_found_by_parent_and_status_not_by_step() {
    let mut other = child("x", "running");
    other.parent_id = Some("elsewhere".into());
    let e = engine(
        vec![],
        vec![
            child("a", "running"),
            child("b", "awaiting_approval"),
            child("c", "idle"),
            other,
        ],
    );
    let mut busy = e.busy_children("o");
    busy.sort();
    assert_eq!(busy, ["a", "b"]);
}

/// jira-epic-cohorte FR-50: the hosts' turns are braked too, and an adopted host has no `parentId`.
#[test]
fn an_adopted_host_of_a_ticket_step_is_a_busy_child_too() {
    use crate::orchestrator::ticket::testutil::ticket_step;
    let mut hosted = ticket_step(1, FleetStepState::Active, "orb-1");
    hosted.session_id = Some("adopted".into());
    let mut adopted = child("adopted", "running");
    adopted.parent_id = None;
    let mut calm = child("calm-host", "idle");
    calm.parent_id = None;
    let mut idle_hosted = ticket_step(2, FleetStepState::Active, "orb-2");
    idle_hosted.session_id = Some("calm-host".into());
    let e = engine(
        vec![hosted, idle_hosted],
        vec![adopted, calm, child("a", "running")],
    );
    let mut busy = e.busy_children("o");
    busy.sort();
    assert_eq!(busy, ["a", "adopted"]);
}

#[test]
fn the_meters_emit_only_when_the_figure_moved() {
    let mut seen = std::collections::HashMap::new();
    assert!(tokens_changed(&mut seen, "o", (0, false)), "first sight");
    assert!(!tokens_changed(&mut seen, "o", (0, false)));
    assert!(tokens_changed(&mut seen, "o", (10, false)));
    assert!(tokens_changed(&mut seen, "o", (10, true)), "partial moved");
    assert!(!tokens_changed(&mut seen, "o", (10, true)));
    assert!(
        tokens_changed(&mut seen, "p", (10, true)),
        "per orchestrator"
    );
}

#[test]
fn a_partial_total_counts_null_counters_as_zero() {
    let e = engine(vec![], vec![with_tokens(child("a", "idle"), Some(5), None)]);
    assert_eq!(e.orchestrator_tokens("o"), (5, true));
}

/// jira-epic-cohorte FR-7: the way cohorte's documents reach the fleets.
#[test]
fn update_fleets_runs_on_orchestrators_only_and_names_the_changed_ones() {
    let e = epic_engine(vec![]);
    let mut plain = test_session();
    plain.id = "plain".into();
    e.sessions_guard().insert("plain".into(), plain);
    assert!(e.update_fleets(&|_| false).is_empty());
    let changed = e.update_fleets(&|f| {
        f.paused = true;
        true
    });
    assert_eq!(changed, ["o"]);
}

/// jira-epic-cohorte FR-7: the turns and the removal of a ticket's host move nothing.
#[test]
fn a_host_settling_or_removed_leaves_its_ticket_step_alone() {
    let mut step =
        crate::orchestrator::ticket::testutil::ticket_step(1, FleetStepState::Active, "orb-1");
    step.session_id = Some("h".into());
    let e = epic_engine(vec![step.clone()]);
    let mut host = test_session();
    host.id = "h".into();
    host.status = "idle".into();
    host.parent_id = Some("o".into());
    e.sessions_guard().insert("h".into(), host);
    assert_eq!(e.settle_child("h"), None);
    assert!(!e.child_removed("o", "h"));
    let now = e.with_session("o", |s| s.fleet.as_ref().unwrap().steps[0].clone());
    assert_eq!(now, Some(step));
}

fn epic_engine(steps: Vec<crate::orchestrator::FleetStep>) -> Engine {
    let mut o = test_session().into_orchestrator(
        OrchestratorMarker {
            scope: config().scope,
            epic: None,
        },
        crate::orchestrator::ticket::testutil::epic_config(),
    );
    o.id = "o".into();
    o.fleet.as_mut().unwrap().steps = steps;
    test_engine_with(o)
}
