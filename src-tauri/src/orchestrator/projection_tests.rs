//! jira-epic-cohorte §4.3: one test per row, on real cohorte documents (`cohorte/fixtures`) where
//! the probe saw one, on a `*.synthetic.json` where it did not.

use super::*;
use crate::cohorte::{parse_feature, parse_ticket};
use crate::orchestrator::ticket::testutil::{epic_config, ticket_step, ROOT};
use crate::orchestrator::ticket::StepPause;
use serde_json::Value;
use FleetStepState::*;

const NOW: u64 = 9_000;

macro_rules! fixture {
    ($name:literal) => {
        include_str!(concat!("../cohorte/fixtures/", $name, ".json"))
    };
}

/// Phases and statuses no real document shows yet: one ticket per case, named after it.
const PHASES: &str = fixture!("v4.3.0/ticket-list-epic-phases.synthetic");
const MERGED_EPIC: &str = fixture!("v4.3.0/ticket-list-merged-epic");
const PR_OPEN: &str = fixture!("v4.3.0/status-pr-open");
const BACK_TO_CP2: &str = fixture!("v4.3.0/status-closing-back-to-cp2");
const FRAMING: &str = fixture!("v4.2.0/status-framing");
const CLOSING: &str = fixture!("v4.3.0/status-closing-learn");
/// `fix-cohorte-menu`, abandoned on 2026-12-07, its ticket back in `backlog`.
const ABANDONED: &str = fixture!("v4.2.0/status-abandoned-with-plan");

/// A root whose kept documents are these: ticket lists or status documents.
fn view(docs: &[&str]) -> RootView {
    let mut v = RootView {
        root: ROOT.into(),
        version: Some("4.3.0".into()),
        tickets: vec![],
        phases: Default::default(),
        snapshotted: true,
        features: Default::default(),
    };
    for doc in docs {
        let doc: Value = serde_json::from_str(doc).unwrap();
        let mut add = |ticket: &Value, feature: &Value| {
            let t = parse_ticket(ticket).unwrap();
            if feature.is_object() {
                let f = parse_feature(feature).unwrap();
                v.features.insert(t.id.clone(), f);
            }
            v.tickets.push(t);
        };
        match doc["tickets"].as_array() {
            Some(list) => list.iter().for_each(|t| add(t, &t["feature"])),
            None => add(&doc["ticket"], &doc["feature"]),
        }
    }
    v
}

fn fleet(steps: Vec<FleetStep>) -> PersistedFleet {
    PersistedFleet {
        config: epic_config(),
        paused: false,
        steps,
    }
}

fn with_slot(mut s: FleetStep, holds_slot: bool) -> FleetStep {
    s.cohorte = Some(StepCohorte {
        holds_slot,
        ..StepCohorte::default()
    });
    s
}

/// `step` once `doc` arrived.
fn after(step: FleetStep, doc: &str) -> FleetStep {
    let mut f = fleet(vec![step]);
    project(&mut f, &view(&[doc]), NOW);
    f.steps.remove(0)
}

/// A queued step filed as `id`, once `doc` arrived.
fn from_queued(id: &str, doc: &str) -> FleetStep {
    after(ticket_step(1, Queued, id), doc)
}

fn filed_as(mut s: FleetStep, id: &str) -> FleetStep {
    s.step.ticket.as_mut().unwrap().cohorte_id = Some(id.into());
    s
}

fn slot(s: &FleetStep) -> bool {
    s.cohorte.as_ref().unwrap().holds_slot
}

fn phase(s: &FleetStep) -> Option<&str> {
    s.cohorte.as_ref().unwrap().phase.as_deref()
}

fn hold(s: &FleetStep) -> Option<TicketHold> {
    s.cohorte.as_ref().unwrap().hold
}

// ---- row 1, FR-8 ----

#[test]
fn row_1_a_done_step_never_moves_whatever_the_feature_does_next() {
    let mut done = ticket_step(1, Done, "interrupted-43");
    done.ended_at = Some(5);
    // Sent back to CP2 after its merge.
    let s = after(done.clone(), BACK_TO_CP2);
    assert_eq!((s.state, s.ended_at, slot(&s)), (Done, Some(5), false));
    assert_eq!(
        phase(&s),
        Some("cp2"),
        "the card can still say what happened"
    );
    // Abandoned, failed, rejected, or gone from the list.
    for (id, doc) in [
        ("fix-cohorte-menu", ABANDONED),
        ("failed", PHASES),
        ("prb-7-to-reject", MERGED_EPIC),
        ("nowhere", PHASES),
    ] {
        let s = after(filed_as(done.clone(), id), doc);
        assert_eq!(
            (s.state, s.ended_at, slot(&s)),
            (Done, Some(5), false),
            "{id}"
        );
        assert!(s.error.is_none() && hold(&s).is_none(), "{id}");
    }
}

// ---- rows 2 and 3 ----

#[test]
fn row_2_a_merged_pr_is_done_whatever_the_phase() {
    for (id, at, doc) in [
        (
            "adopt-42",
            "closing",
            fixture!("v4.2.0/status-closing-learn"),
        ),
        ("adopt-43", "closing", CLOSING),
        (
            "adopt-43",
            "acceptance",
            fixture!("v4.3.0/status-acceptance-note-failed"),
        ),
        (
            "adopt-43",
            "cp2",
            fixture!("v4.3.0/status-merged-back-to-cp2.synthetic"),
        ),
    ] {
        let s = after(with_slot(ticket_step(1, Active, id), true), doc);
        assert_eq!((s.state, s.ended_at), (Done, Some(NOW)), "{at}");
        assert_eq!((phase(&s), slot(&s)), (Some(at), false));
    }
}

#[test]
fn row_2_comes_before_row_6() {
    let mut v = view(&[CLOSING]);
    v.features.get_mut("adopt-43").unwrap().phase = "abandoned".into();
    let mut f = fleet(vec![ticket_step(1, Active, "adopt-43")]);
    assert!(project(&mut f, &v, NOW));
    assert_eq!(f.steps[0].state, Done);
}

#[test]
fn row_3_a_closing_feature_is_done_even_without_a_pr() {
    // Adopted as merged: their `pr` is null.
    for (id, at, doc) in [
        (
            "interrupted-43",
            "closing",
            fixture!("v4.3.0/status-closing-drive-killed"),
        ),
        ("closing-43", "acceptance", MERGED_EPIC),
    ] {
        let s = from_queued(id, doc);
        assert!(s.cohorte.as_ref().unwrap().pr.is_none());
        assert_eq!((s.state, phase(&s), slot(&s)), (Done, Some(at), false));
    }
    let mut v = view(&[PHASES]);
    v.features.get_mut("done").unwrap().pull_request = None;
    let mut f = fleet(vec![ticket_step(1, Active, "done")]);
    project(&mut f, &v, NOW);
    assert_eq!(f.steps[0].state, Done);
}

// ---- rows 4 and 5 ----

#[test]
fn row_4_a_feature_at_work_is_active_and_holds_a_slot() {
    for (id, at, doc) in [
        ("provisioning", "provisioning", PHASES),
        ("add-login", "framing", FRAMING),
        (
            "prb-5-base-without-script",
            "framing",
            fixture!("v4.3.0/take-no-lead"),
        ),
        ("cp1", "cp1", PHASES),
        ("freezing", "freezing", PHASES),
        (
            "remind-patients",
            "autopilot",
            fixture!("v4.3.0/status-no-control"),
        ),
        (
            "export-csv",
            "cp2",
            fixture!("v4.2.0/status-cp2-terminal-question"),
        ),
        // Merged, but Francois never saw it and no PR says it (§7).
        ("interrupted-43", "cp2", BACK_TO_CP2),
        ("cp3", "cp3", PHASES),
        ("shipping", "shipping", PHASES),
    ] {
        let mut step = ticket_step(1, Queued, id);
        step.starting = true;
        let s = after(step, doc);
        assert_eq!(
            (s.state, phase(&s), slot(&s)),
            (Active, Some(at), true),
            "{id}"
        );
        assert!(s.ended_at.is_none() && hold(&s).is_none(), "{id}");
        assert!(!s.starting, "{id}: the start is over");
    }
}

#[test]
fn row_5_an_open_pr_is_active_without_a_slot() {
    for (id, doc) in [
        ("adopt-42", fixture!("v4.2.0/status-pr-open")),
        ("adopt-43", PR_OPEN),
        ("merging", PHASES),
        ("closed-pr", PHASES), // FR-48: closed without a merge decides nothing
    ] {
        let s = after(with_slot(ticket_step(1, Active, id), true), doc);
        assert_eq!((s.state, slot(&s)), (Active, false), "{id}");
        assert!(s.cohorte.unwrap().pr.is_some(), "{id}");
    }
}

// ---- row 6, FR-9 ----

#[test]
fn row_6_a_feature_stopped_after_the_plan_fails_its_step() {
    let s = from_queued("failed", PHASES);
    assert_eq!((s.state, s.ended_at, slot(&s)), (Failed, Some(NOW), false));
    assert_eq!(s.error.unwrap().message, "git worktree add failed");

    let running = with_slot(ticket_step(1, Active, "fix-cohorte-menu"), true);
    let s = after(running, ABANDONED);
    assert_eq!((s.state, slot(&s)), (Failed, false));
    assert!(s.error.unwrap().message.contains("abandoned"));

    // The date never moves while it stays failed.
    let mut failed = ticket_step(1, Failed, "fix-cohorte-menu");
    failed.ended_at = Some(5);
    assert_eq!(after(failed, ABANDONED).ended_at, Some(5));
}

#[test]
fn row_6_an_unreadable_date_counts_as_after() {
    let mut v = view(&[ABANDONED]);
    v.features.get_mut("fix-cohorte-menu").unwrap().updated_at = "soon".into();
    let mut f = fleet(vec![ticket_step(1, Active, "fix-cohorte-menu")]);
    project(&mut f, &v, NOW);
    assert_eq!(
        f.steps[0].state, Failed,
        "never queued, which would start it again"
    );
}

#[test]
fn a_failed_step_whose_feature_runs_again_is_active_and_loses_its_end() {
    let mut failed = ticket_step(1, Failed, "add-login");
    failed.ended_at = Some(5);
    failed.error = Some(AppError::new(ErrorCode::Internal, "x"));
    let s = after(failed.clone(), FRAMING);
    assert_eq!((s.state, s.ended_at, s.error), (Active, None, None));
    // Straight to done: dated when the merge is seen, not when it failed.
    let s = after(filed_as(failed, "adopt-43"), CLOSING);
    assert_eq!((s.state, s.ended_at, s.error), (Done, Some(NOW), None));
}

#[test]
fn a_dropped_step_never_comes_back() {
    let mut f = fleet(vec![ticket_step(1, Dropped, "add-login")]);
    assert!(!project(&mut f, &view(&[FRAMING]), NOW));
    assert_eq!(f.steps[0].state, Dropped);
}

// ---- row 7 ----

#[test]
fn row_7_an_unknown_phase_keeps_the_last_state_and_slot() {
    for (id, doc) in [
        ("unknown-phase", PHASES),
        // `checkpoint` is in the contract, and cohorte never writes it as a phase (stand-in).
        ("add-login", fixture!("v4.2.0/status-cp2")),
    ] {
        for (state, holds) in [(Active, true), (Active, false), (Queued, false)] {
            let s = after(with_slot(ticket_step(1, state, id), holds), doc);
            assert_eq!((s.state, slot(&s)), (state, holds), "{id}");
            assert!(phase(&s).is_some(), "{id}: shown as cohorte says it");
        }
        let mut failed = ticket_step(1, Failed, id);
        failed.ended_at = Some(5);
        let s = after(failed, doc);
        assert_eq!((s.state, s.ended_at), (Failed, Some(5)), "{id}");
    }
}

// ---- row 8 ----

#[test]
fn row_8_a_ticket_not_filed_stays_queued_and_is_never_guessed_by_its_key() {
    let mut step = ticket_step(1, Queued, "");
    step.step.ticket.as_mut().unwrap().cohorte_id = None;
    let mut f = fleet(vec![step.clone()]);
    assert!(!project(&mut f, &view(&[PHASES]), NOW));
    assert_eq!(f.steps[0], step);
}

#[test]
fn row_8_a_filed_ticket_without_a_feature_is_queued() {
    for (id, doc, held) in [
        ("discussion", PHASES, Some(TicketHold::Cp0)),
        // `validate`
        (
            "second",
            fixture!("v4.2.0/ticket-list"),
            Some(TicketHold::Cp0),
        ),
        ("backlog", PHASES, None),
    ] {
        let s = from_queued(id, doc);
        assert_eq!(
            (s.state, phase(&s), slot(&s)),
            (Queued, None, false),
            "{id}"
        );
        assert_eq!(hold(&s), held, "{id}");
    }
}

#[test]
fn row_8_a_ticket_abandoned_before_the_plan_is_queued() {
    let mut step = ticket_step(1, Queued, "fix-cohorte-menu");
    step.step.ticket.as_mut().unwrap().accepted_at = Some(1_797_000_000_000); // 2026-12-11
    let s = after(step, ABANDONED);
    assert_eq!((s.state, phase(&s), hold(&s)), (Queued, None, None));
    assert_eq!(s.cohorte.unwrap().status.as_deref(), Some("backlog"));
}

// ---- rows 9 to 11 ----

#[test]
fn row_9_a_rejected_ticket_fails_its_step() {
    let s = from_queued("prb-7-to-reject", MERGED_EPIC);
    assert_eq!((s.state, s.ended_at), (Failed, Some(NOW)));
    assert!(s.error.unwrap().message.contains("rejected"));
}

#[test]
fn row_10_a_delivered_ticket_without_a_feature_is_done() {
    for id in ["accepting-no-feature", "done-no-feature"] {
        let s = from_queued(id, PHASES);
        assert_eq!((s.state, s.ended_at), (Done, Some(NOW)), "{id}");
    }
}

#[test]
fn row_11_anything_else_keeps_the_last_state_and_slot() {
    for (state, holds) in [(Active, true), (Active, false), (Queued, false)] {
        let step = with_slot(ticket_step(1, state, "odd-status"), holds);
        let s = after(step.clone(), PHASES);
        assert_eq!((s.state, slot(&s), hold(&s)), (state, holds, None));
        // Vanished from a list that was read: the last stage stays on the card.
        let mut gone = filed_as(step, "nowhere");
        gone.cohorte.as_mut().unwrap().phase = Some("autopilot".into());
        let s = after(gone, PHASES);
        assert_eq!((s.state, slot(&s)), (state, holds));
        assert_eq!(phase(&s), Some("autopilot"));
        assert_eq!(hold(&s), Some(TicketHold::CohorteMissing));
    }
}

// ---- what is read, and what is kept ----

#[test]
fn a_root_not_read_yet_or_another_root_moves_nothing() {
    let step = with_slot(ticket_step(1, Active, "add-login"), true);
    let mut f = fleet(vec![step.clone()]);
    let mut v = view(&[]);
    v.snapshotted = false;
    assert!(!project(&mut f, &v, NOW));
    let mut v = view(&[]);
    v.root = "/w/docs".into();
    assert!(!project(&mut f, &v, NOW));
    assert_eq!(f.steps[0], step);
}

#[test]
fn the_same_documents_change_nothing_twice() {
    let mut f = fleet(vec![ticket_step(1, Queued, "add-login")]);
    let v = view(&[FRAMING]);
    assert!(project(&mut f, &v, NOW));
    assert!(!project(&mut f, &v, NOW + 1));
}

#[test]
fn a_session_step_is_never_projected() {
    let session = crate::orchestrator::testutil::step(1, Active, Some("c"));
    let mut f = fleet(vec![session]);
    assert!(!project(&mut f, &view(&[PHASES]), NOW));
}

#[test]
fn the_cost_follows_the_feature_after_done_and_survives_its_loss() {
    let cost = |f: &PersistedFleet| f.steps[0].cohorte.as_ref().unwrap().cost_usd;
    let mut f = fleet(vec![ticket_step(1, Done, "done")]);
    let mut v = view(&[PHASES]);
    assert!(project(&mut f, &v, NOW));
    assert_eq!(cost(&f), 1.25);
    v.features.get_mut("done").unwrap().cost_usd = 2.0;
    project(&mut f, &v, NOW);
    assert_eq!(cost(&f), 2.0);
    v.features.clear();
    project(&mut f, &v, NOW);
    assert_eq!(cost(&f), 2.0);
}

#[test]
fn the_drivers_own_fields_are_kept() {
    let mut step = ticket_step(1, Queued, "backlog");
    step.starting = true;
    step.cohorte = Some(StepCohorte {
        hold: Some(TicketHold::FetchFailed),
        hold_error: Some(AppError::new(ErrorCode::Internal, "offline")),
        behind: Some(2),
        pause: Some(StepPause::Requested),
        ..StepCohorte::default()
    });
    let s = after(step.clone(), PHASES);
    assert!(s.starting, "a start in progress goes on");
    let c = s.cohorte.unwrap();
    assert_eq!(c.hold, Some(TicketHold::FetchFailed));
    assert_eq!(c.hold_error.unwrap().message, "offline");
    assert_eq!((c.behind, c.pause), (Some(2), Some(StepPause::Requested)));
    // Once cohorte works on the ticket, what held its start is over.
    let c = after(filed_as(step, "shipping"), PHASES).cohorte.unwrap();
    assert!(c.hold.is_none() && c.hold_error.is_none());
}

/// FRAN-106's note: a ticket at `closing` stays takeable (FR-4), and its step is done on the first
/// projection (row 3). That is the same fact read twice — it is merged — so its dependents may start.
#[test]
fn a_ticket_adopted_while_closing_is_done_at_once_and_lets_its_dependents_start() {
    let mut dependent = ticket_step(2, Queued, "backlog");
    dependent.after_keys = vec!["r1:1".into()];
    dependent.cohorte = Some(StepCohorte {
        status: Some("backlog".into()),
        ..StepCohorte::default()
    });
    let mut f = fleet(vec![ticket_step(1, Queued, "interrupted-43"), dependent]);
    assert!(super::super::queue::reserve_tickets(&mut f).is_empty());
    project(
        &mut f,
        &view(&[PHASES, fixture!("v4.3.0/status-closing-drive-killed")]),
        NOW,
    );
    assert_eq!((f.steps[0].state, f.steps[0].ended_at), (Done, Some(NOW)));
    let started = super::super::queue::reserve_tickets(&mut f);
    assert_eq!(started.iter().map(|s| s.index).collect::<Vec<_>>(), [2]);
}

/// jira-epic-cohorte FR-22: the default account changed, so the ticket is missing from the
/// documents; the hold names the account it was filed with.
#[test]
fn a_missing_ticket_names_the_account_it_was_filed_with() {
    let mut step = filed_as(with_slot(ticket_step(1, Active, "x"), true), "nowhere");
    step.step.ticket.as_mut().unwrap().account_id = Some("acc-work".into());
    let s = after(step.clone(), PHASES);
    assert_eq!(hold(&s), Some(TicketHold::CohorteMissing));
    let e = s.cohorte.as_ref().unwrap().hold_error.clone().unwrap();
    assert_eq!(e.detail.unwrap()["accountId"], "acc-work");
    assert!(e.message.contains("acc-work"), "{}", e.message);
    // Filed before the account was recorded: the hold alone.
    step.step.ticket.as_mut().unwrap().account_id = None;
    assert_eq!(after(step, PHASES).cohorte.unwrap().hold_error, None);
}

/// FR-48: with `cohorte ui` closed, cohorte's documents keep saying `OPEN`. What the PR watch read
/// on GitHub for the same PR stays, so the card can say it was closed without a merge.
#[test]
fn github_s_reading_of_a_pr_outlives_the_documents_open() {
    let number = view(&[PR_OPEN]).features["adopt-43"]
        .pull_request
        .clone()
        .unwrap()
        .number;
    let read = |state, number| {
        let mut s = with_slot(ticket_step(1, Active, "adopt-43"), false);
        let c = s.cohorte.as_mut().unwrap();
        c.phase = Some("pr".into());
        c.pr = Some(crate::cohorte::PullRequest {
            number,
            url: "https://github.com/acme/orbit/pull/2".into(),
            state,
            checks: None,
        });
        s
    };
    let pr_state = |s: FleetStep| s.cohorte.unwrap().pr.unwrap().state;
    use crate::cohorte::PullRequestState::*;
    let s = after(read(Closed, number), PR_OPEN);
    assert_eq!((s.state, pr_state(s.clone())), (Active, Closed));
    assert!(
        !slot(&s),
        "closed without a merge: no slot, nothing decided"
    );
    // Another PR, or a reading that said open: the documents' own.
    assert_eq!(pr_state(after(read(Closed, number + 1), PR_OPEN)), Open);
    assert_eq!(pr_state(after(read(Open, number), PR_OPEN)), Open);
    // The watch never makes a step done: GitHub's MERGED alone moves nothing.
    assert_eq!(after(read(Merged, number), PR_OPEN).state, Active);
}

/// FR-50: what *Stop all* got from a drive holds while the drive is where it was.
#[test]
fn a_pause_is_forgotten_once_the_phase_moves() {
    let paused = |phase: &str| {
        let mut s = with_slot(ticket_step(1, Active, "cp3"), true);
        let c = s.cohorte.as_mut().unwrap();
        c.phase = Some(phase.into());
        c.pause = Some(StepPause::Requested);
        s
    };
    assert_eq!(
        after(paused("cp3"), PHASES).cohorte.unwrap().pause,
        Some(StepPause::Requested)
    );
    assert_eq!(
        after(paused("autopilot"), PHASES).cohorte.unwrap().pause,
        None,
        "it reached a checkpoint"
    );
}
