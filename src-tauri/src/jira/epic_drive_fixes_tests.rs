//! FRAN-103 review: a *Drop* during a start or a filing, and *Stop all* / the cost limit against a
//! *Retry* (FR-13, FR-17 – FR-19, FR-43a, FR-50).

use super::*;
use crate::orchestrator::queue;

/// FR-19: a step dropped while its fetch runs is never taken and gets no host.
#[test]
fn a_drop_during_the_fetch_sends_no_take_and_creates_no_host() {
    let (f, d) = filed(vec![planned(1)]);
    *f.during_fetch.lock().unwrap() = Some(|fl| {
        let key = fl.steps[0].key.clone();
        queue::drop_step(fl, &key).unwrap();
    });
    d.pass(&f, O);
    assert_eq!(f.log(), ["list", "fetch"], "no take, no host");
    let s = f.step(0);
    assert_eq!((s.state, s.starting), (Dropped, false));
}

/// FR-43a, FR-50: *Stop all* takes back a Retry's reservation, so no `autopilot` is sent.
#[test]
fn stop_all_takes_back_a_retry_reservation() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    reserve_retry(&f, &key).unwrap();
    let mut fl = f.fleet();
    assert_eq!(queue::revert_reserved(&mut fl), 1, "counted");
    *f.fleet.lock().unwrap() = Some(fl);
    assert_eq!(queue::slots_used(&f.fleet()), 0);
    crate::jira::epic_retry::retry(&f, O, &key);
    assert!(f.log().is_empty(), "{:?}", f.log());
    let s = f.step(0);
    assert_eq!((s.state, s.starting), (Failed, false));
}

/// FR-13: the cost limit reached between the reservation and the job stops the Retry too.
#[test]
fn the_cost_limit_reached_before_the_retry_job_sends_no_autopilot() {
    let (f, _d) = failed_feature(vec![planned(1)]);
    let key = f.step(0).key;
    reserve_retry(&f, &key).unwrap();
    let mut fl = f.fleet();
    fl.config.limits.cost_budget_usd = Some(0.0);
    *f.fleet.lock().unwrap() = Some(fl);
    crate::jira::epic_retry::retry(&f, O, &key);
    assert!(f.log().is_empty(), "{:?}", f.log());
    let s = f.step(0);
    assert_eq!((s.state, s.starting), (Failed, false), "slot released");
}

/// FR-17: a step dropped while an earlier one is being filed is not created.
#[test]
fn a_step_dropped_while_an_earlier_one_is_filed_is_not_created() {
    let f = fake(vec![planned(1), planned(2)]);
    *f.during_create.lock().unwrap() = Some(|fl| {
        let key = fl.steps[1].key.clone();
        let _ = queue::drop_step(fl, &key);
    });
    Driver::default().pass(&f, O);
    let log = f.log();
    assert_eq!(
        log.iter().filter(|l| l.starts_with("create")).count(),
        1,
        "{log:?}"
    );
    assert_eq!(f.step(1).state, Dropped);
    assert_eq!(cohorte_id(&f, 1), None);
}

/// FR-17: a step dropped during its own `create` records no cohorte id.
#[test]
fn a_step_dropped_during_its_own_create_records_no_cohorte_id() {
    let f = fake(vec![planned(1)]);
    *f.during_create.lock().unwrap() = Some(|fl| {
        let key = fl.steps[0].key.clone();
        let _ = queue::drop_step(fl, &key);
    });
    Driver::default().pass(&f, O);
    assert_eq!(f.step(0).state, Dropped);
    assert_eq!(cohorte_id(&f, 0), None);
}

/// FR-6, FR-15/16: a fleet of session steps (no `ticket`, no `config.epic`) is none of the
/// driver's business — no command, and the fleet is the one it was.
#[test]
fn a_session_fleet_is_left_alone_by_the_pass_retry_now_and_host_removed() {
    use crate::orchestrator::testutil::{config, step};
    let steps = vec![
        step(1, Done, Some("s-1")),
        step(2, Active, Some("s-2")),
        step(3, Queued, None),
        step(4, Failed, Some("s-4")),
    ];
    let fl = PersistedFleet {
        config: config(),
        paused: false,
        steps,
    };
    assert!(fl.config.epic.is_none() && fl.steps.iter().all(|s| s.step.ticket.is_none()));
    let f = Fake::new(World::default(), fl.clone());
    let d = Driver::default();

    d.pass(&f, O);
    assert!(f.log().is_empty(), "pass: {:?}", f.log());
    assert_eq!(f.fleet(), fl, "pass");

    d.retry_now(O, &f.step(3).key);
    d.pass(&f, O);
    assert!(f.log().is_empty(), "retry_now + pass: {:?}", f.log());
    assert_eq!(f.fleet(), fl, "retry_now + pass");

    let mut after = f.fleet();
    for s in ["s-1", "s-2", "s-4", "unknown"] {
        assert!(!queue::host_removed(&mut after, s), "host_removed {s}");
    }
    assert_eq!(after, fl, "host_removed");
}
