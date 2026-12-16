//! `OrchestratorGate` against a fake `GateHost` (FR-6..FR-11, FR-13, §7.1–7.3).

use super::*;
use crate::orchestrator::policy::testutil::{snapshot, spawn_step};
use crate::orchestrator::EditPlanStep;
use serde_json::json;

#[derive(Default)]
struct FakeHost {
    /// `(id, parentId, orchestrator)`
    sessions: Vec<(String, Option<String>, bool)>,
    snap: Mutex<Option<PolicySnapshot>>,
    accepted: Mutex<Vec<SpawnPlan>>,
    fail_accept: bool,
    changes: Mutex<Vec<(String, Option<SpawnPlan>)>>,
}

impl GateHost for FakeHost {
    fn caller(&self, id: &str) -> Option<CallerKind> {
        self.sessions
            .iter()
            .find(|(s, _, _)| s == id)
            .map(|(_, p, o)| CallerKind {
                parent_id: p.clone(),
                orchestrator: *o,
            })
    }
    fn snapshot(&self, id: &str) -> Option<PolicySnapshot> {
        (id == "o1")
            .then(|| self.snap.lock().unwrap().clone())
            .flatten()
    }
    fn accept(&self, plan: &SpawnPlan) -> Result<Vec<AcceptedStep>, AppError> {
        if self.fail_accept {
            return Err(AppError::new(ErrorCode::Internal, "disk full"));
        }
        self.accepted.lock().unwrap().push(plan.clone());
        Ok(plan
            .steps
            .iter()
            .map(|s| AcceptedStep {
                name: s.name.clone(),
                session_id: None,
                queued: true,
            })
            .collect())
    }
    fn fleet_changed(&self, id: &str, pending: Option<&SpawnPlan>) {
        self.changes
            .lock()
            .unwrap()
            .push((id.into(), pending.cloned()));
    }
}

fn host_with(snap: PolicySnapshot) -> Arc<FakeHost> {
    Arc::new(FakeHost {
        sessions: vec![
            ("o1".into(), None, true),
            ("plain".into(), None, false),
            ("child".into(), Some("o1".into()), false),
        ],
        snap: Mutex::new(Some(snap)),
        ..FakeHost::default()
    })
}

fn gate_with(snap: PolicySnapshot) -> (OrchestratorGate, Arc<FakeHost>) {
    let host = host_with(snap);
    (OrchestratorGate::new(host.clone()), host)
}

fn caller(id: &str) -> CallerSession {
    CallerSession {
        session_id: id.into(),
    }
}

fn req(steps: Vec<SpawnStep>) -> SessionSpawnParams {
    SessionSpawnParams { steps }
}

fn two_steps() -> SessionSpawnParams {
    let mut b = spawn_step("b", Some("docs"));
    b.after = Some(vec![1]);
    req(vec![spawn_step("a", Some("p1")), b])
}

fn detail(e: AppError) -> serde_json::Value {
    assert_eq!(e.code, ErrorCode::CliCapabilityDenied, "{e:?}");
    e.detail.unwrap()
}

fn park(gate: &OrchestratorGate) -> String {
    match gate.submit(&caller("o1"), two_steps()).unwrap() {
        SpawnRequestState::AwaitingApproval { request_id } => request_id,
        s => panic!("not parked: {s:?}"),
    }
}

fn edit_step(s: &super::super::PlanStep) -> EditPlanStep {
    EditPlanStep {
        name: s.name.clone(),
        task: s.task.clone(),
        project_id: s.project_id.clone(),
        model_id: s.model_id.clone(),
        permission_mode: s.permission_mode.clone(),
        worktree: s.worktree,
        branch: s.branch.clone(),
        base_ref: s.base_ref.clone(),
        after: s.after.clone(),
        ticket: s.ticket.clone(),
    }
}

// ---- FR-6 ----

#[test]
fn only_an_orchestrator_may_spawn() {
    let (gate, host) = gate_with(snapshot());
    let d = detail(gate.submit(&caller("plain"), two_steps()).unwrap_err());
    assert_eq!(d, json!({ "reason": "notOrchestrator" }));
    let d = detail(gate.submit(&caller("child"), two_steps()).unwrap_err());
    assert_eq!(d, json!({ "reason": "nested" }));
    let d = detail(gate.submit(&caller("ghost"), two_steps()).unwrap_err());
    assert_eq!(d["reason"], "notOrchestrator");
    assert!(host.changes.lock().unwrap().is_empty());
    assert!(gate.pending_of("o1").is_none());
}

// ---- FR-7: every check refuses the whole request and creates nothing ----

#[test]
fn each_policy_check_refuses_the_whole_request_and_creates_nothing() {
    let mut out_of_scope = two_steps();
    out_of_scope.steps[1].project = Some("orbit-web".into());
    let mut escalate = two_steps();
    escalate.steps[0].permission_mode = Some("bypassPermissions".into());
    let mut bad_model = two_steps();
    bad_model.steps[1].model = Some("gpt-9".into());
    let cases: Vec<(&str, PolicySnapshot, SessionSpawnParams, serde_json::Value)> = vec![
        (
            "scope",
            snapshot(),
            out_of_scope,
            json!({"reason":"scope","step":2}),
        ),
        (
            "escalation",
            snapshot(),
            escalate,
            json!({"reason":"escalation","step":1}),
        ),
        (
            "model",
            snapshot(),
            bad_model,
            json!({"reason":"model","step":2}),
        ),
        (
            "limit",
            PolicySnapshot {
                live_steps: 7,
                ..snapshot()
            },
            two_steps(),
            json!({"reason":"limit"}),
        ),
        (
            "budget",
            PolicySnapshot {
                tokens_used: 3_000_000,
                ..snapshot()
            },
            two_steps(),
            json!({"reason":"budget"}),
        ),
        (
            "paused",
            PolicySnapshot {
                paused: true,
                ..snapshot()
            },
            two_steps(),
            json!({"reason":"paused"}),
        ),
    ];
    for (name, snap, r, want) in cases {
        let (gate, host) = gate_with(snap);
        let d = detail(gate.submit(&caller("o1"), r).unwrap_err());
        assert_eq!(d, want, "{name}");
        assert!(gate.pending_of("o1").is_none(), "{name}: parked");
        assert!(host.accepted.lock().unwrap().is_empty(), "{name}: accepted");
        assert!(host.changes.lock().unwrap().is_empty(), "{name}: emitted");
    }
}

#[test]
fn a_second_plan_while_one_is_pending_is_refused() {
    let (gate, _) = gate_with(snapshot());
    let first = park(&gate);
    let d = detail(gate.submit(&caller("o1"), two_steps()).unwrap_err());
    assert_eq!(d, json!({ "reason": "pending" }));
    assert_eq!(gate.pending_of("o1").unwrap().request_id, first);
}

// ---- FR-9 / FR-11 ----

#[test]
fn ask_before_spawning_parks_the_resolved_plan_and_emits() {
    let (gate, host) = gate_with(snapshot());
    let id = park(&gate);
    let plan = gate.pending_of("o1").unwrap();
    assert_eq!(plan.request_id, id);
    assert_eq!(plan.orchestrator_id, "o1");
    assert_eq!(plan.steps.len(), 2);
    assert_eq!(plan.steps[1].project_id, "p2");
    assert_eq!(plan.steps[1].after, vec![1]);
    assert_eq!(plan.steps[0].branch.as_deref(), Some("orch/release/a"));
    assert_eq!(
        plan.argv,
        "francois session spawn --parent 'release 0.47' --worktree --model sonnet \
         --accept-edits --base-ref main ×2"
    );
    let changes = host.changes.lock().unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].0, "o1");
    assert_eq!(changes[0].1.as_ref(), Some(&plan));
    assert!(host.accepted.lock().unwrap().is_empty());
}

#[test]
fn without_ask_before_spawning_the_plan_goes_straight_to_accept() {
    let mut snap = snapshot();
    snap.config.ask_before_spawning = false;
    let (gate, host) = gate_with(snap);
    let s = gate.submit(&caller("o1"), two_steps()).unwrap();
    let SpawnRequestState::Accepted { request_id, steps } = &s else {
        panic!("{s:?}")
    };
    assert_eq!(steps.len(), 2);
    assert!(steps.iter().all(|s| s.queued));
    assert_eq!(host.accepted.lock().unwrap()[0].request_id, *request_id);
    assert!(gate.pending_of("o1").is_none());
    assert_eq!(gate.state(&caller("o1"), request_id).unwrap(), s);
    assert_eq!(host.changes.lock().unwrap()[0].1, None);
}

#[test]
fn the_argv_comes_from_the_resolved_steps_not_the_agents_text() {
    let (gate, _) = gate_with(snapshot());
    let mut r = two_steps();
    r.steps[0].model = Some("opus".into());
    gate.submit(&caller("o1"), r).unwrap();
    let plan = gate.pending_of("o1").unwrap();
    assert!(
        !plan.argv.contains("--model"),
        "models differ: {}",
        plan.argv
    );
    assert!(plan.argv.ends_with("×2"));
}

// ---- state / subscribe ----

#[test]
fn state_is_the_owners_only() {
    let (gate, _) = gate_with(snapshot());
    let id = park(&gate);
    assert_eq!(
        gate.state(&caller("o1"), &id).unwrap(),
        SpawnRequestState::AwaitingApproval {
            request_id: id.clone()
        }
    );
    assert_eq!(
        gate.state(&caller("plain"), &id).unwrap_err().code,
        ErrorCode::CliCallerInvalid
    );
    assert_eq!(
        gate.state(&caller("o1"), &"nope".to_string())
            .unwrap_err()
            .code,
        ErrorCode::CliCallerInvalid
    );
}

#[test]
fn subscribers_see_park_and_decision() {
    let (gate, _) = gate_with(snapshot());
    let rx = gate.subscribe();
    let id = park(&gate);
    assert!(matches!(
        rx.try_recv().unwrap(),
        SpawnRequestState::AwaitingApproval { .. }
    ));
    gate.decide(DecideInput {
        request_id: id,
        decision: Decision::Deny,
        reason: None,
    })
    .unwrap();
    assert!(matches!(
        rx.try_recv().unwrap(),
        SpawnRequestState::Denied { .. }
    ));
    drop(rx);
    park_again_after_decision(&gate);
}

fn park_again_after_decision(gate: &OrchestratorGate) {
    // A dropped receiver is pruned, never an error; and a decided request no
    // longer counts as pending.
    park(gate);
    assert!(gate.lock().subscribers.is_empty());
}

// ---- FR-10 ----

#[test]
fn edit_replaces_the_steps_wholesale_and_rerenders_the_argv() {
    let (gate, host) = gate_with(snapshot());
    let id = park(&gate);
    let plan = gate.pending_of("o1").unwrap();
    // Reorder: b first (no after), a second depending on it, plus a new step.
    let mut b = edit_step(&plan.steps[1]);
    b.after = vec![];
    let mut a = edit_step(&plan.steps[0]);
    a.after = vec![1];
    a.model_id = "opus".into();
    let mut c = edit_step(&plan.steps[0]);
    c.name = "c".into();
    c.branch = None;
    let edited = gate
        .edit_plan(EditPlanInput {
            request_id: id.clone(),
            steps: vec![b, a, c],
        })
        .unwrap();
    assert_eq!(edited.request_id, id);
    let names: Vec<&str> = edited.steps.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["b", "a", "c"]);
    assert_eq!(edited.steps[1].after, vec![1]);
    assert_eq!(edited.steps[1].model_label, "Opus");
    assert_eq!(edited.steps[2].branch.as_deref(), Some("orch/release/c"));
    assert!(edited.argv.ends_with("×3") && !edited.argv.contains("--model"));
    assert_eq!(gate.pending_of("o1").unwrap(), edited);
    assert_eq!(host.changes.lock().unwrap().last().unwrap().1, Some(edited));
}

#[test]
fn an_edit_with_a_forward_after_or_an_out_of_scope_step_is_rejected_whole() {
    let (gate, host) = gate_with(snapshot());
    let id = park(&gate);
    let before = gate.pending_of("o1").unwrap();
    let emitted = host.changes.lock().unwrap().len();

    let mut forward: Vec<EditPlanStep> = before.steps.iter().map(edit_step).collect();
    forward[0].after = vec![2];
    let e = gate
        .edit_plan(EditPlanInput {
            request_id: id.clone(),
            steps: forward,
        })
        .unwrap_err();
    assert_eq!(e.code, ErrorCode::InvalidInput);
    assert_eq!(e.detail.unwrap(), json!({ "step": 1, "field": "after" }));

    let mut dangling: Vec<EditPlanStep> = before.steps.iter().map(edit_step).collect();
    dangling[1].after = vec![5];
    assert_eq!(
        gate.edit_plan(EditPlanInput {
            request_id: id.clone(),
            steps: dangling
        })
        .unwrap_err()
        .code,
        ErrorCode::InvalidInput
    );

    let mut outside: Vec<EditPlanStep> = before.steps.iter().map(edit_step).collect();
    outside[1].project_id = "orbit-web".into();
    let d = detail(
        gate.edit_plan(EditPlanInput {
            request_id: id.clone(),
            steps: outside,
        })
        .unwrap_err(),
    );
    assert_eq!(d, json!({ "reason": "scope", "step": 2 }));

    let mut escalate: Vec<EditPlanStep> = before.steps.iter().map(edit_step).collect();
    escalate[0].permission_mode = "bypassPermissions".into();
    assert_eq!(
        detail(
            gate.edit_plan(EditPlanInput {
                request_id: id.clone(),
                steps: escalate
            })
            .unwrap_err()
        )["reason"],
        "escalation"
    );

    assert_eq!(
        gate.edit_plan(EditPlanInput {
            request_id: id,
            steps: vec![]
        })
        .unwrap_err()
        .code,
        ErrorCode::InvalidInput
    );
    assert_eq!(
        gate.pending_of("o1").unwrap(),
        before,
        "pending plan unchanged"
    );
    assert_eq!(
        host.changes.lock().unwrap().len(),
        emitted,
        "nothing emitted"
    );
}

#[test]
fn an_edit_is_not_refused_as_pending_by_its_own_request() {
    let (gate, _) = gate_with(snapshot());
    let id = park(&gate);
    let steps = gate
        .pending_of("o1")
        .unwrap()
        .steps
        .iter()
        .map(edit_step)
        .collect();
    assert!(gate
        .edit_plan(EditPlanInput {
            request_id: id,
            steps
        })
        .is_ok());
}

#[test]
fn editing_or_deciding_a_request_that_is_not_pending_is_refused() {
    let (gate, _) = gate_with(snapshot());
    let id = park(&gate);
    let steps: Vec<EditPlanStep> = gate
        .pending_of("o1")
        .unwrap()
        .steps
        .iter()
        .map(edit_step)
        .collect();
    gate.decide(DecideInput {
        request_id: id.clone(),
        decision: Decision::Approve,
        reason: None,
    })
    .unwrap();
    assert_eq!(
        gate.edit_plan(EditPlanInput {
            request_id: id.clone(),
            steps
        })
        .unwrap_err()
        .code,
        ErrorCode::OrchRequestNotPending
    );
    for decision in [Decision::Approve, Decision::Deny] {
        let e = gate
            .decide(DecideInput {
                request_id: id.clone(),
                decision,
                reason: None,
            })
            .unwrap_err();
        assert_eq!(e.code, ErrorCode::OrchRequestNotPending);
    }
}

// ---- decide: FR-12 handoff / FR-13 ----

#[test]
fn approve_hands_the_plan_to_accept_and_clears_pending() {
    let (gate, host) = gate_with(snapshot());
    let id = park(&gate);
    let plan = gate.pending_of("o1").unwrap();
    let s = gate
        .decide(DecideInput {
            request_id: id.clone(),
            decision: Decision::Approve,
            reason: None,
        })
        .unwrap();
    assert!(matches!(&s, SpawnRequestState::Accepted { steps, .. } if steps.len() == 2));
    assert_eq!(host.accepted.lock().unwrap().as_slice(), [plan]);
    assert!(gate.pending_of("o1").is_none());
    assert_eq!(gate.state(&caller("o1"), &id).unwrap(), s);
    assert_eq!(host.changes.lock().unwrap().last().unwrap().1, None);
}

#[test]
fn a_failed_accept_keeps_the_plan_pending() {
    let host = Arc::new(FakeHost {
        fail_accept: true,
        ..Arc::try_unwrap(host_with(snapshot())).ok().unwrap()
    });
    let gate = OrchestratorGate::new(host);
    let id = park(&gate);
    let e = gate
        .decide(DecideInput {
            request_id: id.clone(),
            decision: Decision::Approve,
            reason: None,
        })
        .unwrap_err();
    assert_eq!(e.code, ErrorCode::Internal);
    assert_eq!(gate.pending_of("o1").unwrap().request_id, id);
}

#[test]
fn deny_creates_nothing_and_carries_the_reason() {
    let (gate, host) = gate_with(snapshot());
    let id = park(&gate);
    let s = gate
        .decide(DecideInput {
            request_id: id.clone(),
            decision: Decision::Deny,
            reason: Some("too broad".into()),
        })
        .unwrap();
    assert_eq!(
        serde_json::to_value(&s).unwrap(),
        json!({ "requestId": id, "state": "denied", "reason": "too broad" })
    );
    assert!(host.accepted.lock().unwrap().is_empty());
    assert!(gate.pending_of("o1").is_none());
    assert_eq!(gate.state(&caller("o1"), &id).unwrap(), s);
}

#[test]
fn a_reason_is_deny_only_and_at_most_500_chars() {
    let (gate, _) = gate_with(snapshot());
    let id = park(&gate);
    for (decision, reason) in [
        (Decision::Deny, "x".repeat(501)),
        (Decision::Approve, "because".to_string()),
    ] {
        let e = gate
            .decide(DecideInput {
                request_id: id.clone(),
                decision,
                reason: Some(reason),
            })
            .unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
        assert_eq!(e.detail.unwrap()["field"], "reason");
    }
    assert!(gate.pending_of("o1").is_some(), "still pending");
    assert!(gate
        .decide(DecideInput {
            request_id: id,
            decision: Decision::Deny,
            reason: Some("é".repeat(500)),
        })
        .is_ok());
}

#[test]
fn removing_the_orchestrator_denies_its_pending_plan() {
    let (gate, _) = gate_with(snapshot());
    let rx = gate.subscribe();
    let id = park(&gate);
    let _ = rx.try_recv();
    gate.deny_pending_of("o1", "orchestrator removed");
    let want = SpawnRequestState::Denied {
        request_id: id.clone(),
        reason: Some("orchestrator removed".into()),
    };
    assert_eq!(rx.try_recv().unwrap(), want);
    assert_eq!(gate.state(&caller("o1"), &id).unwrap(), want);
    gate.deny_pending_of("o1", "again"); // nothing pending: a no-op
}

// ---- plan-time branch check (FR-7/FR-10, §10 2026-12-10) ----

#[test]
fn a_bad_or_duplicate_branch_refuses_the_submit_and_parks_nothing() {
    let (gate, host) = gate_with(snapshot());
    let mut bad = two_steps();
    bad.steps[1].branch = Some("feat/x..y".into());
    let e = gate.submit(&caller("o1"), bad).unwrap_err();
    assert_eq!(e.code, ErrorCode::InvalidInput);
    assert_eq!(e.detail.unwrap(), json!({ "step": 2, "field": "branch" }));
    let mut dup = two_steps();
    dup.steps[1].branch = Some("orch/release/a".into()); // step 1's default
    let e = gate.submit(&caller("o1"), dup).unwrap_err();
    assert_eq!(e.detail.unwrap(), json!({ "step": 2, "field": "branch" }));
    assert!(gate.pending_of("o1").is_none());
    assert!(host.changes.lock().unwrap().is_empty());
}

#[test]
fn the_default_branch_is_checked_too() {
    let mut snap = snapshot();
    snap.branch_segment = "bad.lock".into();
    let (gate, _) = gate_with(snap);
    let e = gate.submit(&caller("o1"), two_steps()).unwrap_err();
    assert_eq!(e.detail.unwrap(), json!({ "step": 1, "field": "branch" }));
}

#[test]
fn an_edit_with_a_bad_branch_leaves_the_pending_plan_unchanged() {
    let (gate, _) = gate_with(snapshot());
    let id = park(&gate);
    let before = gate.pending_of("o1").unwrap();
    for branch in ["has space", "orch/release/a"] {
        let mut steps: Vec<EditPlanStep> = before.steps.iter().map(edit_step).collect();
        steps[1].branch = Some(branch.into());
        let e = gate
            .edit_plan(EditPlanInput {
                request_id: id.clone(),
                steps,
            })
            .unwrap_err();
        assert_eq!(
            e.detail.unwrap(),
            json!({ "step": 2, "field": "branch" }),
            "{branch}"
        );
    }
    assert_eq!(gate.pending_of("o1").unwrap(), before);
}

// Amendment 2026-12-13: `auto` over a default that asks is the user's call only.
#[test]
fn the_conductor_cannot_ask_for_auto_but_the_user_can_pick_it() {
    let (gate, host) = gate_with(snapshot());
    let mut climb = two_steps();
    climb.steps[1].permission_mode = Some("auto".into());
    let d = detail(gate.submit(&caller("o1"), climb).unwrap_err());
    assert_eq!(d, json!({ "reason": "escalation", "step": 2 }));
    assert!(gate.pending_of("o1").is_none());
    assert!(host.accepted.lock().unwrap().is_empty());

    let request_id = park(&gate);
    let mut steps: Vec<EditPlanStep> = gate
        .pending_of("o1")
        .unwrap()
        .steps
        .iter()
        .map(edit_step)
        .collect();
    steps[1].permission_mode = "auto".into();
    let plan = gate.edit_plan(EditPlanInput { request_id, steps }).unwrap();
    assert_eq!(plan.steps[1].permission_mode, "auto");
}

/// jira-epic-cohorte FR-27: a `ticket` refusal parks nothing and accepts nothing; an edit of an
/// epic's pending plan keeps its ticket steps through the same check.
#[test]
fn a_ticket_refusal_creates_nothing_and_an_epic_plan_survives_its_edit() {
    let mut snap = snapshot();
    snap.config = crate::orchestrator::ticket::testutil::epic_config();
    let (gate, host) = gate_with(snap);
    let ticket = |name: &str, key: &str| {
        let mut s = spawn_step(name, None);
        s.ticket = Some(key.into());
        s
    };
    let e = gate
        .submit(
            &caller("o1"),
            req(vec![ticket("a", "ORB-1"), ticket("b", "OPS-1")]),
        )
        .unwrap_err();
    assert_eq!(detail(e)["why"], "notInEpic");
    assert!(gate.pending_of("o1").is_none());
    assert!(host.accepted.lock().unwrap().is_empty());
    assert!(host.changes.lock().unwrap().is_empty());

    let request_id = match gate.submit(&caller("o1"), req(vec![ticket("a", "ORB-1")])) {
        Ok(SpawnRequestState::AwaitingApproval { request_id }) => request_id,
        other => panic!("{other:?}"),
    };
    let plan = gate.pending_of("o1").unwrap();
    assert!(plan.argv.ends_with("--tickets ORB-1"), "{}", plan.argv);
    let mut steps: Vec<EditPlanStep> = plan.steps.iter().map(edit_step).collect();
    steps[0].name = "renamed".into();
    let edited = gate
        .edit_plan(EditPlanInput {
            request_id: request_id.clone(),
            steps: steps.clone(),
        })
        .unwrap();
    assert_eq!(edited.steps[0].name, "renamed");
    assert_eq!(edited.steps[0].ticket.as_ref().unwrap().ticket.key, "ORB-1");
    // A session step slipped into the edit is refused whole; the plan stays as it was.
    let mut session = steps[0].clone();
    session.name = "x".into();
    session.ticket = None;
    steps.push(session);
    let e = gate
        .edit_plan(EditPlanInput { request_id, steps })
        .unwrap_err();
    assert_eq!(detail(e)["why"], "missing");
    assert_eq!(gate.pending_of("o1").unwrap().steps.len(), 1);
}

// ---- jira-epic-cohorte FR-37 / FR-29 ----

#[test]
fn only_the_users_edit_adds_a_ticket_that_was_not_chosen() {
    use crate::orchestrator::ticket::testutil::{epic_config, ticket_ref};
    let mut snap = snapshot();
    let mut epic = epic_config().epic.unwrap();
    let mut unchosen = epic.children[0].clone();
    unchosen.ticket = ticket_ref("ORB-4");
    unchosen.chosen = false;
    epic.children.push(unchosen);
    snap.config.epic = Some(epic);
    let (gate, _) = gate_with(snap);
    let t = |name: &str, key: &str| {
        let mut s = spawn_step(name, None);
        s.ticket = Some(key.into());
        s
    };
    // The orchestrator's own plan may not name it (FR-29)…
    let d = detail(
        gate.submit(&caller("o1"), req(vec![t("a", "ORB-1"), t("b", "ORB-4")]))
            .unwrap_err(),
    );
    assert_eq!(
        d,
        json!({ "reason": "ticket", "step": 2, "why": "excluded" })
    );
    // …the user's Edit order may (FR-37).
    let request_id = match gate
        .submit(&caller("o1"), req(vec![t("a", "ORB-1")]))
        .unwrap()
    {
        SpawnRequestState::AwaitingApproval { request_id } => request_id,
        s => panic!("not parked: {s:?}"),
    };
    let first = gate.pending_of("o1").unwrap().steps[0].clone();
    let mut added = edit_step(&first);
    added.name = "b".into();
    added.ticket.as_mut().unwrap().ticket = ticket_ref("ORB-4");
    let plan = gate
        .edit_plan(EditPlanInput {
            request_id,
            steps: vec![edit_step(&first), added],
        })
        .unwrap();
    let keys: Vec<_> = plan
        .steps
        .iter()
        .map(|s| s.ticket.as_ref().unwrap().ticket.key.clone())
        .collect();
    assert_eq!(keys, ["ORB-1", "ORB-4"]);
}
