//! jira-epic-cohorte FR-46 – FR-50, FR-13 (EP-9, FRAN-113) over the driver's fake world: a fake
//! `gh` (`World::github`) and a fake cohorte (`autopilot`, `pause`, `World::drives`).

use super::*;
use crate::cohorte::WaitingCode;
use crate::jira::epic_watch::{Watch, WATCH_MS};
use crate::orchestrator::queue;

const PR: u64 = 12;

/// ORB-1 at phase `pr` with its PR open; ORB-2 filed, in `backlog`, waiting for ORB-1's merge.
fn at_pr() -> (Fake, Driver) {
    let w = World {
        tickets: vec![
            json!({"id": "orb-1", "title": "ORB-1 one", "status": "pr", "updated": RECENT}),
            json!({"id": "orb-2", "title": "ORB-2 two", "status": "backlog", "updated": RECENT}),
        ],
        features: vec![json!({
            "id": "orb-1", "ticketId": "orb-1", "phase": "pr", "updatedAt": RECENT,
            "branch": "feat/orb-1", "worktree": "/w/orbit/.worktrees/orb-1",
            "pr": {"number": PR, "url": "https://github.com/acme/orbit/pull/12", "state": "OPEN"}
        })],
        ..World::default()
    };
    let one = ticket_step(1, Active, "orb-1");
    let mut two = ticket_step(2, Queued, "orb-2");
    two.after_keys = vec![one.key.clone()];
    let f = Fake::new(w, fleet(2, vec![one, two]));
    f.event();
    f.world.lock().unwrap().log.clear();
    (f, Driver::default())
}

fn merged(f: &Fake) {
    f.world
        .lock()
        .unwrap()
        .github
        .insert(PR, PullRequestState::Merged);
}

fn pr_state(f: &Fake, i: usize) -> PullRequestState {
    f.step(i).cohorte.unwrap().pr.unwrap().state
}

// ---------- FR-46: the watch ----------

#[test]
fn no_gh_call_without_a_step_at_pr() {
    let (f, _) = at_pr();
    let mut fl = f.fleet();
    fl.steps[0].cohorte.as_mut().unwrap().phase = Some("autopilot".into());
    *f.fleet.lock().unwrap() = Some(fl);
    let watch = Watch::default();
    for _ in 0..3 {
        watch.tick(&f, false);
        f.later(WATCH_MS);
    }
    assert!(f.log().is_empty(), "{:?}", f.log());
    // A dropped step at `pr` is not watched either.
    let mut fl = f.fleet();
    fl.steps[0].cohorte.as_mut().unwrap().phase = Some("pr".into());
    fl.steps[0].state = Dropped;
    *f.fleet.lock().unwrap() = Some(fl);
    watch.tick(&f, false);
    assert!(f.log().is_empty(), "{:?}", f.log());
}

#[test]
fn one_gh_call_per_root_at_most_every_minute() {
    let (f, _) = at_pr();
    // A second step of the same root at `pr`: still one call.
    let mut fl = f.fleet();
    let mut three = fl.steps[0].clone();
    three.key = "r1:3".into();
    three.index = 3;
    three.cohorte.as_mut().unwrap().pr.as_mut().unwrap().number = 14;
    fl.steps.push(three);
    *f.fleet.lock().unwrap() = Some(fl);
    let watch = Watch::default();
    watch.tick(&f, false);
    assert_eq!(f.log(), ["gh 12,14"]);
    f.later(WATCH_MS - 1);
    watch.tick(&f, false);
    assert_eq!(
        f.world.lock().unwrap().count("gh"),
        1,
        "not before a minute"
    );
    f.later(1);
    watch.tick(&f, false);
    assert_eq!(f.world.lock().unwrap().count("gh"), 2);
}

#[test]
fn hidden_windows_read_four_times_less_and_failures_back_off() {
    let (f, _) = at_pr();
    let watch = Watch::default();
    let calls = |f: &Fake| f.world.lock().unwrap().count("gh");
    watch.tick(&f, true);
    f.later(3 * WATCH_MS);
    watch.tick(&f, true);
    assert_eq!(calls(&f), 1, "hidden: four minutes");
    f.later(WATCH_MS);
    watch.tick(&f, true);
    assert_eq!(calls(&f), 2);
    // Failures: 2, 4, 8, then 10 minutes.
    let (f, _) = at_pr();
    f.fails("gh", AppError::new(ErrorCode::GhFailed, "offline"));
    let watch = Watch::default();
    let mut waits = Vec::new();
    let mut last = f.now();
    watch.tick(&f, false);
    while waits.len() < 5 {
        f.later(1_000);
        let before = calls(&f);
        watch.tick(&f, false);
        if calls(&f) > before {
            waits.push((f.now() - last) / 1_000 * 1_000);
            last = f.now();
        }
    }
    let m = WATCH_MS;
    assert_eq!(waits, [2 * m, 4 * m, 8 * m, 10 * m, 10 * m]);
    // A reading that works again: back to a minute.
    f.heals("gh");
    f.later(10 * m);
    watch.tick(&f, false);
    f.later(m);
    let before = calls(&f);
    watch.tick(&f, false);
    assert_eq!(calls(&f), before + 1);
}

// ---------- FR-47: merged ----------

/// The EP-9 criterion: merged on GitHub with `cohorte ui` closed, the command goes once, and the
/// dependent ticket starts.
#[test]
fn a_pr_merged_on_github_closes_the_feature_once_and_starts_the_dependent() {
    let (f, d) = at_pr();
    let watch = Watch::default();
    watch.tick(&f, false);
    assert_eq!(f.log(), ["gh 12"], "open: nothing else");
    merged(&f);
    // cohorte has not closed it yet: the step is still at `pr`, read again a minute later.
    for _ in 0..3 {
        f.later(WATCH_MS);
        watch.tick(&f, false);
    }
    assert_eq!(
        f.world.lock().unwrap().count("autopilot"),
        1,
        "{:?}",
        f.log()
    );
    assert!(f.log().contains(&"autopilot orb-1".to_string()));
    assert_eq!(f.step(0).state, Active, "the watch never makes a step done");
    // cohorte closes it; its poller's event projects; the driver starts ORB-2.
    f.event();
    assert_eq!(f.step(0).state, Done);
    d.pass(&f, O);
    let log = f.log();
    let after_merge: Vec<_> = log
        .iter()
        .skip_while(|l| !l.starts_with("autopilot"))
        .collect();
    assert!(after_merge.contains(&&"take orb-2".to_string()), "{log:?}");
    // No step at `pr` any more: no call.
    let calls = f.world.lock().unwrap().count("gh");
    f.later(WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(f.world.lock().unwrap().count("gh"), calls);
}

#[test]
fn a_failed_spawn_is_sent_again_at_the_next_reading_and_exit_4_never() {
    let (f, _) = at_pr();
    merged(&f);
    f.fails(
        "autopilot",
        AppError::new(ErrorCode::CohorteCliFailed, "spawn"),
    );
    let watch = Watch::default();
    watch.tick(&f, false);
    f.heals("autopilot");
    f.later(WATCH_MS);
    watch.tick(&f, false);
    f.later(WATCH_MS);
    watch.tick(&f, false);
    let tries: Vec<_> = f
        .log()
        .into_iter()
        .filter(|l| l.starts_with("autopilot"))
        .collect();
    assert_eq!(tries, ["autopilot orb-1 ✗", "autopilot orb-1"]);

    // Exit 4: `cohorte ui` drives it and watches PRs itself.
    let (f, _) = at_pr();
    merged(&f);
    f.fails(
        "autopilot",
        AppError::new(ErrorCode::CohorteDrivenElsewhere, "pid 7"),
    );
    let watch = Watch::default();
    for _ in 0..3 {
        watch.tick(&f, false);
        f.later(WATCH_MS);
    }
    assert_eq!(f.world.lock().unwrap().count("autopilot"), 1);

    // Exit 5 (the project's gate wants a person): final, like exit 4. Exit 1 and any other failure
    // are sent again after the root's backoff (FR-47, reversed by decision; see the tests below).
    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", person_only());
    let watch = Watch::default();
    for _ in 0..3 {
        watch.tick(&f, false);
        f.later(WATCH_MS);
    }
    assert_eq!(f.world.lock().unwrap().count("autopilot"), 1);

    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", exit_1());
    let watch = Watch::default();
    for _ in 0..3 {
        watch.tick(&f, false);
        f.later(WATCH_MS);
    }
    assert_eq!(
        f.world.lock().unwrap().count("autopilot"),
        2,
        "after its 2 min"
    );
}

/// "At most every 60 s" per root, even when the step read is not the one that comes next.
#[test]
fn a_step_reaching_pr_just_after_another_left_it_waits_its_minute() {
    let (f, _) = at_pr();
    let watch = Watch::default();
    watch.tick(&f, false); // ORB-1 read at t
    let set_phase = |f: &Fake, i: usize, phase: &str| {
        let mut fl = f.fleet();
        let pr = fl.steps[0].cohorte.as_ref().and_then(|c| c.pr.clone());
        let c = fl.steps[i].cohorte.get_or_insert_with(StepCohorte::default);
        c.phase = Some(phase.into());
        if c.pr.is_none() {
            c.pr = pr;
        }
        *f.fleet.lock().unwrap() = Some(fl);
    };
    set_phase(&f, 0, "closing");
    f.later(20_000);
    watch.tick(&f, false); // nothing at pr
    set_phase(&f, 1, "pr");
    watch.tick(&f, false);
    assert_eq!(f.world.lock().unwrap().count("gh"), 1, "t + 20 s: not yet");
    f.later(40_000);
    watch.tick(&f, false);
    assert_eq!(f.world.lock().unwrap().count("gh"), 2, "t + 60 s");
}

/// FR-47: closing is not a start — neither *Pause fleet* nor the cost limit holds it, and the
/// cost limit stops nothing that runs (FR-13).
#[test]
fn a_merge_is_closed_while_paused_or_past_the_cost_limit() {
    for (paused, budget) in [(true, None), (false, Some(0.0))] {
        let (f, d) = at_pr();
        let mut fl = f.fleet();
        fl.paused = paused;
        fl.config.limits.cost_budget_usd = budget;
        *f.fleet.lock().unwrap() = Some(fl);
        merged(&f);
        Watch::default().tick(&f, false);
        assert_eq!(
            f.world.lock().unwrap().count("autopilot"),
            1,
            "{paused} {budget:?}"
        );
        f.event();
        assert_eq!(f.step(0).state, Done);
        d.pass(&f, O);
        assert_eq!(
            f.world.lock().unwrap().count("take"),
            0,
            "{paused} {budget:?}"
        );
        assert_eq!(f.step(1).state, Queued);
    }
}

// ---------- FR-48: closed without a merge ----------

#[test]
fn a_pr_closed_without_a_merge_is_said_and_nothing_is_decided() {
    let (f, d) = at_pr();
    f.world
        .lock()
        .unwrap()
        .github
        .insert(PR, PullRequestState::Closed);
    Watch::default().tick(&f, false);
    assert_eq!(pr_state(&f, 0), PullRequestState::Closed);
    // cohorte's own documents still say OPEN: the reading stays.
    f.event();
    assert_eq!(pr_state(&f, 0), PullRequestState::Closed);
    let s = f.step(0);
    assert_eq!(s.state, Active);
    assert!(!s.cohorte.unwrap().holds_slot);
    d.pass(&f, O);
    let log = f.log();
    assert!(
        !log.iter()
            .any(|l| l.starts_with("autopilot") || l.starts_with("take")),
        "{log:?}"
    );
    // Reopened: the watch reads OPEN again.
    f.world
        .lock()
        .unwrap()
        .github
        .insert(PR, PullRequestState::Open);
    let watch = Watch::default();
    watch.tick(&f, false);
    assert_eq!(pr_state(&f, 0), PullRequestState::Open);
}

// ---------- FR-50: Stop all ----------

fn drive(phase: &str, waiting: WaitingCode, controls: bool) -> DriveFacts {
    DriveFacts {
        phase: phase.into(),
        waiting,
        controls,
    }
}

/// The EP-9 criterion: one `--pause` per drive Francois owns, the others reported.
#[test]
fn stop_all_pauses_each_owned_drive_once_and_reports_the_others() {
    use crate::orchestrator::ticket::StepPause::*;
    let mut w = World::default();
    let cases = [
        ("a", drive("autopilot", WaitingCode::None, true)),
        ("b", drive("autopilot", WaitingCode::None, true)),
        ("c", drive("autopilot", WaitingCode::Elsewhere, true)),
        ("d", drive("framing", WaitingCode::None, true)),
        ("e", drive("autopilot", WaitingCode::None, false)),
        ("f", drive("cp2", WaitingCode::Checkpoint, true)),
        ("g", drive("autopilot", WaitingCode::None, true)),
    ];
    for (id, facts) in &cases {
        w.drives.insert((*id).into(), facts.clone());
    }
    let steps = cases
        .iter()
        .enumerate()
        .map(|(i, (id, _))| ticket_step(i as u32 + 1, Active, id))
        .collect();
    let f = Fake::new(w, fleet(8, steps));
    Driver::default().stop_drives(&f, O);
    let pauses: Vec<_> = (0..cases.len())
        .map(|i| f.step(i).cohorte.and_then(|c| c.pause))
        .collect();
    assert_eq!(
        pauses,
        [
            Some(Requested),
            Some(Requested),
            Some(Elsewhere),
            Some(NotPausable),
            Some(Unsupported),
            None,
            Some(Requested),
        ]
    );
    assert_eq!(
        f.log(),
        ["pause a", "pause b", "pause g"],
        "one per owned drive"
    );
}

#[test]
fn a_refused_pause_says_failed_and_exit_4_says_elsewhere() {
    use crate::orchestrator::ticket::StepPause::*;
    for (e, want) in [
        (
            AppError::new(ErrorCode::CohorteCliFailed, "not in the autopilot"),
            Failed,
        ),
        (
            AppError::new(ErrorCode::CohorteDrivenElsewhere, "pid 9"),
            Elsewhere,
        ),
    ] {
        let mut w = World::default();
        w.drives
            .insert("a".into(), drive("autopilot", WaitingCode::None, true));
        let f = Fake::new(w, fleet(2, vec![ticket_step(1, Active, "a")]));
        f.fails("pause", e);
        Driver::default().stop_drives(&f, O);
        assert_eq!(f.step(0).cohorte.unwrap().pause, Some(want));
    }
}

#[test]
fn stop_all_sends_nothing_to_a_queued_or_failed_step_and_nothing_is_saved() {
    let mut w = World::default();
    w.drives
        .insert("a".into(), drive("autopilot", WaitingCode::None, true));
    w.drives
        .insert("b".into(), drive("autopilot", WaitingCode::None, true));
    let f = Fake::new(
        w,
        fleet(
            2,
            vec![ticket_step(1, Queued, "a"), ticket_step(2, Failed, "b")],
        ),
    );
    Driver::default().stop_drives(&f, O);
    assert!(f.log().is_empty(), "{:?}", f.log());
    // `pause` is memory only.
    let mut fl = f.fleet();
    fl.steps[0].cohorte = Some(StepCohorte {
        pause: Some(crate::orchestrator::ticket::StepPause::Requested),
        ..StepCohorte::default()
    });
    let mut saved = json!({});
    write_record(&mut saved, None, None, Some(&fl));
    assert!(!saved.to_string().contains("\"pause\""), "{saved}");
}

/// FR-50's second step: a start whose `take` was not sent is taken back, even mid-fetch.
#[test]
fn a_stop_all_during_the_fetch_sends_no_take() {
    let (f, d) = filed(vec![planned(1)]);
    *f.during_fetch.lock().unwrap() = Some(|fl| {
        fl.paused = true;
        queue::revert_reserved(fl);
    });
    d.pass(&f, O);
    assert_eq!(f.log(), ["list", "fetch"]);
    let s = f.step(0);
    assert_eq!((s.state, s.starting), (Queued, false));
    assert!(s.cohorte.unwrap().hold.is_none(), "taken back, not failed");
}

/// FR-13: a cost limit reached while a start fetches stops it before `take`; *Start now* is
/// refused, and nothing that runs is stopped.
#[test]
fn the_cost_limit_stops_a_start_before_take_and_start_now() {
    let (f, d) = filed(vec![planned(1)]);
    *f.during_fetch.lock().unwrap() = Some(|fl| fl.config.limits.cost_budget_usd = Some(0.0));
    d.pass(&f, O);
    assert_eq!(f.log(), ["list", "fetch"]);
    assert!(!f.step(0).starting);
    // Every later pass starts nothing, and *Start now* is refused with `cost`.
    *f.during_fetch.lock().unwrap() = None;
    d.pass(&f, O);
    assert_eq!(f.world.lock().unwrap().count("fetch"), 1);
    let mut fl = f.fleet();
    let e = queue::reserve_now(&mut fl, &f.step(0).key, 0, false).unwrap_err();
    assert_eq!(e.code, ErrorCode::OrchLimitReached);
    assert_eq!(e.detail.unwrap()["limit"], "cost");
}

/// FR-49: *Pause fleet* holds the queue only: the watch goes on, and so does a running drive (no
/// pause is sent).
#[test]
fn pause_fleet_holds_the_queue_and_nothing_else() {
    let (f, d) = at_pr();
    let mut fl = f.fleet();
    fl.paused = true;
    *f.fleet.lock().unwrap() = Some(fl);
    Watch::default().tick(&f, false);
    d.pass(&f, O);
    let log = f.log();
    assert_eq!(log[0], "gh 12", "the watch goes on");
    let held = ["fetch", "take", "pause", "autopilot"];
    assert!(
        !log.iter().any(|l| held.iter().any(|h| l.starts_with(h))),
        "{log:?}"
    );
}

#[test]
fn a_restart_reads_a_feature_still_at_pr_again() {
    let (f, _) = at_pr();
    merged(&f);
    // The merge was sent before the quit, and cohorte did not close it: a new process sends it
    // once more, which is what a feature still at `pr` needs.
    Watch::default().tick(&f, false);
    let fl = restarted(f.fleet());
    *f.fleet.lock().unwrap() = Some(fl);
    Watch::default().tick(&f, false);
    assert_eq!(f.world.lock().unwrap().count("autopilot"), 2);
}

fn person_only() -> AppError {
    AppError::with_detail(ErrorCode::CohortePersonOnly, "gate", json!({"exitCode": 5}))
}

fn exit_1() -> AppError {
    // what `cohorte::cli::failed_with` makes of an exit 1
    AppError::with_detail(
        ErrorCode::CohorteCliFailed,
        "nothing to drive",
        json!({"exitCode": 1, "stderr": "error: nothing to drive"}),
    )
}

fn autopilots(f: &Fake) -> usize {
    f.world.lock().unwrap().count("autopilot")
}

/// FR-47 (reversed by decision): exit 1 is sent again, after the root's backoff and not before.
#[test]
fn a_refused_close_is_sent_again_after_its_backoff_and_not_before() {
    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", exit_1());
    let watch = Watch::default();
    watch.tick(&f, false); // t: read, sent, refused -> one failure, 2 min
    assert_eq!(autopilots(&f), 1);
    f.later(WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 1, "t + 1 min: not yet");
    f.later(WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 2, "t + 2 min: sent again");
    // Refused again: ×4, then ×8, never past 10 min.
    f.later(2 * WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 2, "t + 4 min: the wait is 4 min now");
    f.later(2 * WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 3);
    f.heals("autopilot");
    f.later(10 * WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 4);
    f.later(10 * WATCH_MS);
    watch.tick(&f, false);
    assert_eq!(autopilots(&f), 4, "sent: never again");
}

/// FR-47: exit 5 (the project's gate wants a person) is final, like exit 4.
#[test]
fn a_close_refused_with_exit_5_is_final() {
    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", person_only());
    let watch = Watch::default();
    for _ in 0..4 {
        watch.tick(&f, false);
        f.later(10 * WATCH_MS);
    }
    assert_eq!(autopilots(&f), 1);
    assert!(f.step(0).cohorte.unwrap().hold_error.is_none());
}

/// FR-47: the refusal is on the step (`hold_error`, never `hold`) until the close is sent.
#[test]
fn the_refusal_is_recorded_on_the_step_then_cleared_once_sent() {
    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", exit_1());
    let watch = Watch::default();
    watch.tick(&f, false);
    let c = f.step(0).cohorte.unwrap();
    assert_eq!(c.hold_error.unwrap().message, "nothing to drive");
    assert!(c.hold.is_none(), "holds are for queued steps");
    f.heals("autopilot");
    f.later(2 * WATCH_MS);
    watch.tick(&f, false);
    assert!(f.step(0).cohorte.unwrap().hold_error.is_none());
}

/// FR-47: the refusal does not outlive `pr`.
#[test]
fn the_refusal_is_cleared_when_the_step_leaves_pr() {
    let (f, _) = at_pr();
    merged(&f);
    f.fails("autopilot", exit_1());
    let watch = Watch::default();
    watch.tick(&f, false);
    assert!(f.step(0).cohorte.unwrap().hold_error.is_some());
    let mut fl = f.fleet();
    fl.steps[0].cohorte.as_mut().unwrap().phase = Some("closing".into());
    *f.fleet.lock().unwrap() = Some(fl);
    f.later(WATCH_MS);
    watch.tick(&f, false);
    assert!(f.step(0).cohorte.unwrap().hold_error.is_none());
}
