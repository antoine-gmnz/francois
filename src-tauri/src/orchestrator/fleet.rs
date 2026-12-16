//! orchestrator §6: the pure halves of the fleet the gate touches — turning an
//! accepted plan into `FleetStep`s, and the `FleetState` view (with its
//! memory-only meters, FR-17/FR-23) the `fleet.update` event carries.

use super::persist::PersistedFleet;
use super::queue;
use super::{FleetMeters, FleetState, FleetStep, FleetStepState, SpawnPlan};

/// FR-12 (the part OR-4 owns): every step of an accepted plan joins the fleet
/// as `queued`, keyed `${requestId}:${index}`, its `after` turned into keys.
/// Starting them is the queue's (FR-15, OR-5).
pub(crate) fn queued_steps(plan: &SpawnPlan) -> Vec<FleetStep> {
    let key = |i: u32| format!("{}:{i}", plan.request_id);
    plan.steps
        .iter()
        .zip(1u32..)
        .map(|(step, index)| FleetStep {
            key: key(index),
            request_id: plan.request_id.clone(),
            index,
            step: step.clone(),
            state: FleetStepState::Queued,
            session_id: None,
            after_keys: step.after.iter().map(|&a| key(a)).collect(),
            error: None,
            ended_at: None,
            cohorte: None,
            starting: false,
        })
        .collect()
}

/// jira-epic-cohorte §4.3 row 6: dates the ticket steps of a plan being
/// accepted, so that what cohorte did with a ticket before it does not count.
pub(crate) fn stamp_accepted(steps: &mut [FleetStep], now: u64) {
    for t in steps.iter_mut().filter_map(|s| s.step.ticket.as_mut()) {
        t.accepted_at = Some(now);
    }
}

/// jira-epic-cohorte FR-27 `planned`: the identities (site + Jira id, MA FR-13) held by ticket
/// steps that are not dropped — never the key, which Jira can change under a planned ticket. A
/// failed one still holds its ticket: it can be retried (FR-43a), and a second step would file it
/// twice. `site` is the epic's, for a ref that carries none.
pub(crate) fn planned_tickets(steps: &[FleetStep], site: &str) -> Vec<String> {
    steps
        .iter()
        .filter(|s| s.state != FleetStepState::Dropped)
        .filter_map(|s| s.step.ticket.as_ref().map(|t| t.ticket.uid_in(site)))
        .collect()
}

/// jira-epic-cohorte FR-37: a ticket the user added in *Edit order* becomes chosen once its plan is
/// accepted, so the snapshot says what the fleet holds. Children are matched by identity, not key.
pub(crate) fn mark_chosen(epic: &mut super::ticket::EpicSnapshot, steps: &[FleetStep]) {
    let site = epic.site.clone();
    for t in steps.iter().filter_map(|s| s.step.ticket.as_ref()) {
        let want = t.ticket.uid_in(&site);
        if let Some(c) = epic
            .children
            .iter_mut()
            .find(|c| c.ticket.uid_in(&site) == want)
        {
            c.chosen = true;
        }
    }
}

/// FR-7 `limit`: started, done or queued steps count; dropped and failed don't.
pub(crate) fn live_steps(steps: &[FleetStep]) -> u32 {
    let n = steps
        .iter()
        .filter(|s| {
            matches!(
                s.state,
                FleetStepState::Queued | FleetStepState::Active | FleetStepState::Done
            )
        })
        .count();
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// FR-17: the sum of the children's cumulative input + output tokens. A
/// `None` counter counts as 0 and makes the sum partial.
pub(crate) fn sum_tokens(
    children: impl IntoIterator<Item = (Option<u64>, Option<u64>)>,
) -> (u64, bool) {
    children
        .into_iter()
        .fold((0, false), |(sum, partial), (i, o)| {
            (
                sum.saturating_add(i.unwrap_or(0))
                    .saturating_add(o.unwrap_or(0)),
                partial || i.is_none() || o.is_none(),
            )
        })
}

/// The `FleetState` of an orchestrator.
pub(crate) fn state_of(
    orchestrator_id: &str,
    fleet: &PersistedFleet,
    pending: Option<SpawnPlan>,
    (tokens_used, tokens_partial): (u64, bool),
) -> FleetState {
    let limits = &fleet.config.limits;
    FleetState {
        orchestrator_id: orchestrator_id.to_string(),
        paused: fleet.paused,
        pending,
        steps: fleet.steps.clone(),
        meters: FleetMeters {
            active: u32::try_from(queue::slots_used(fleet)).unwrap_or(u32::MAX),
            max_parallel: limits.max_parallel,
            sessions: live_steps(&fleet.steps),
            max_sessions: limits.max_sessions,
            tokens_used,
            tokens_partial,
            token_budget: limits.token_budget,
            cost_usd: fleet.config.epic.is_some().then(|| queue::cost_usd(fleet)),
            cost_budget_usd: limits.cost_budget_usd,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::testutil::{config, plan_step, step};

    #[test]
    fn planned_tickets_are_every_ticket_step_but_the_dropped() {
        use crate::orchestrator::ticket::testutil::ticket_step;
        let steps = vec![
            ticket_step(1, FleetStepState::Queued, "c1"),
            ticket_step(2, FleetStepState::Failed, "c2"),
            ticket_step(3, FleetStepState::Done, "c3"),
            ticket_step(4, FleetStepState::Dropped, "c4"),
            step(5, FleetStepState::Active, Some("s5")),
        ];
        let site = crate::orchestrator::ticket::testutil::SITE;
        assert_eq!(
            planned_tickets(&steps, site),
            [
                format!("{site}/1"),
                format!("{site}/2"),
                format!("{site}/3")
            ]
        );
    }

    #[test]
    fn a_ref_without_a_site_takes_the_snapshots() {
        use crate::orchestrator::ticket::testutil::ticket_step;
        let mut s = ticket_step(1, FleetStepState::Queued, "c1");
        s.step.ticket.as_mut().unwrap().ticket.site = None;
        assert_eq!(
            planned_tickets(&[s], "acme.atlassian.net"),
            ["acme.atlassian.net/1"]
        );
    }

    #[test]
    fn an_accepted_ticket_becomes_chosen_in_the_snapshot() {
        use crate::orchestrator::ticket::testutil::{epic_config, ticket_step};
        let mut epic = epic_config().epic.unwrap();
        epic.children[0].chosen = false;
        let other = epic.children[0].clone();
        epic.children
            .push(crate::orchestrator::ticket::EpicSnapshotChild {
                ticket: crate::orchestrator::ticket::testutil::ticket_ref("ORB-7"),
                ..other
            });
        mark_chosen(&mut epic, &[ticket_step(1, FleetStepState::Queued, "c1")]);
        assert!(epic.children[0].chosen);
        assert!(
            !epic.children[1].chosen,
            "a ticket outside the plan is left as it was"
        );
    }

    #[test]
    fn a_moved_ticket_is_marked_chosen_by_its_uid() {
        use crate::orchestrator::ticket::testutil::{epic_config, ticket_step};
        let mut epic = epic_config().epic.unwrap();
        epic.children[0].chosen = false;
        // The step still says ORB-1; the snapshot's child (same Jira id) now says WEB-1.
        epic.children[0].ticket.key = "WEB-1".into();
        mark_chosen(&mut epic, &[ticket_step(1, FleetStepState::Queued, "c1")]);
        assert!(epic.children[0].chosen);
    }

    fn plan() -> SpawnPlan {
        let mut b = plan_step("b");
        b.after = vec![1];
        SpawnPlan {
            request_id: "r9".into(),
            orchestrator_id: "o".into(),
            created_at: 1,
            steps: vec![plan_step("a"), b],
            argv: String::new(),
        }
    }

    #[test]
    fn an_accepted_plan_joins_the_fleet_queued_with_keyed_dependencies() {
        let steps = queued_steps(&plan());
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].key, "r9:1");
        assert_eq!(steps[1].key, "r9:2");
        assert_eq!(steps[1].index, 2);
        assert_eq!(steps[1].after_keys, vec!["r9:1".to_string()]);
        assert!(steps.iter().all(|s| s.state == FleetStepState::Queued
            && s.session_id.is_none()
            && s.request_id == "r9"));
    }

    #[test]
    fn accepting_a_plan_dates_its_ticket_steps() {
        use crate::orchestrator::ticket::testutil::ticket_step;
        let mut p = plan();
        p.steps[0].ticket = ticket_step(1, FleetStepState::Queued, "x").step.ticket;
        let mut steps = queued_steps(&p);
        stamp_accepted(&mut steps, 77);
        assert_eq!(steps[0].step.ticket.as_ref().unwrap().accepted_at, Some(77));
        assert!(steps[1].step.ticket.is_none());
    }

    #[test]
    fn live_steps_skip_dropped_and_failed() {
        let steps = vec![
            step(1, FleetStepState::Queued, None),
            step(2, FleetStepState::Active, Some("c")),
            step(3, FleetStepState::Done, Some("d")),
            step(4, FleetStepState::Failed, None),
            step(5, FleetStepState::Dropped, None),
        ];
        assert_eq!(live_steps(&steps), 3);
    }

    #[test]
    fn tokens_sum_input_and_output_and_flag_unknown_counters() {
        assert_eq!(
            sum_tokens([(Some(10), Some(5)), (Some(1), Some(1))]),
            (17, false)
        );
        assert_eq!(sum_tokens([(Some(10), None)]), (10, true));
        assert_eq!(sum_tokens(std::iter::empty()), (0, false));
    }

    #[test]
    fn state_of_carries_limits_and_counts_into_the_meters() {
        let fleet = PersistedFleet {
            config: config(),
            paused: true,
            steps: vec![
                step(1, FleetStepState::Active, Some("c")),
                step(2, FleetStepState::Queued, None),
                step(3, FleetStepState::Failed, None),
            ],
        };
        let s = state_of("o", &fleet, Some(plan()), (42, true));
        assert_eq!(s.orchestrator_id, "o");
        assert!(s.paused);
        assert_eq!(s.pending.unwrap().request_id, "r9");
        assert_eq!(s.steps.len(), 3);
        let m = s.meters;
        assert_eq!((m.active, m.sessions), (1, 2));
        assert_eq!(
            (m.max_parallel, m.max_sessions, m.token_budget),
            (4, 8, 3_000_000)
        );
        assert_eq!((m.tokens_used, m.tokens_partial), (42, true));
    }
}
