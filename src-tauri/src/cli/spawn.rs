//! cli-companion FR-21..24: the `session.spawn` handler and FR-22 shape
//! validation. Order is auth -> shape -> gate; escalation (bypassPermissions,
//! out-of-scope project, budget) is the gate's to refuse (FR-24), never here.
//!
//! Validation errors are `INVALID_INPUT` with `detail: { step, field }`:
//! `step` is the 1-based index of the offending step, and `0` for a failure of
//! the request as a whole (`field: "steps"`).

use super::gate::{CallerSession, SessionSpawnParams, SpawnGate, SpawnStep};
use crate::ipc::{AppError, ErrorCode};
use crate::session::valid_permission_mode;
use serde_json::{json, Value};

/// cli-companion FR-22, amended by jira-epic-cohorte (EP-5): an epic can have more than 16
/// tickets, and `after` cannot point into another request.
const MAX_STEPS: usize = 32;
const MAX_TASK_BYTES: usize = 32 * 1024;

fn invalid(step: usize, field: &str, message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::InvalidInput,
        message,
        json!({ "step": step, "field": field }),
    )
}

/// `^[a-z0-9][a-z0-9._-]{0,47}$`
fn valid_name(name: &str) -> bool {
    let b = name.as_bytes();
    let ok = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    !b.is_empty()
        && b.len() <= 48
        && ok(b[0])
        && b[1..]
            .iter()
            .all(|&c| ok(c) || matches!(c, b'.' | b'_' | b'-'))
}

fn validate_step(i: usize, step: &SpawnStep, seen: &[&str]) -> Result<(), AppError> {
    if !valid_name(&step.name) {
        return Err(invalid(
            i,
            "name",
            "step name must match ^[a-z0-9][a-z0-9._-]{0,47}$",
        ));
    }
    if seen.contains(&step.name.as_str()) {
        return Err(invalid(i, "name", "step names must be unique"));
    }
    if step.task.is_empty() {
        return Err(invalid(i, "task", "task must not be empty"));
    }
    if step.task.len() > MAX_TASK_BYTES {
        return Err(invalid(i, "task", "task exceeds 32 KiB"));
    }
    if let Some(mode) = &step.permission_mode {
        if !valid_permission_mode(mode) {
            return Err(invalid(i, "permissionMode", "unknown permission mode"));
        }
    }
    if let Some(key) = &step.ticket {
        if !crate::ticket_ref::is_jira_key(key) {
            return Err(invalid(i, "ticket", "ticket must be a Jira key"));
        }
        // FR-28: cohorte's, not the agent's.
        for (field, set) in [
            ("model", step.model.is_some()),
            ("permissionMode", step.permission_mode.is_some()),
            ("worktree", step.worktree.is_some()),
            ("branch", step.branch.is_some()),
            ("baseRef", step.base_ref.is_some()),
        ] {
            if set {
                return Err(invalid(
                    i,
                    field,
                    "a ticket step leaves this field to cohorte",
                ));
            }
        }
    }
    for &a in step.after.iter().flatten() {
        if a < 1 || a as usize >= i {
            return Err(invalid(
                i,
                "after",
                "after must name earlier steps (1-based)",
            ));
        }
    }
    Ok(())
}

/// FR-22.
pub(crate) fn validate(req: &SessionSpawnParams) -> Result<(), AppError> {
    if req.steps.is_empty() || req.steps.len() > MAX_STEPS {
        return Err(invalid(0, "steps", "a request has 1 to 32 steps"));
    }
    let mut seen: Vec<&str> = Vec::new();
    for (idx, step) in req.steps.iter().enumerate() {
        validate_step(idx + 1, step, &seen)?;
        seen.push(&step.name);
    }
    Ok(())
}

/// Which field of a step object has the wrong type or is missing, if any.
fn bad_field(o: &serde_json::Map<String, Value>) -> Option<&'static str> {
    let is_str = |k: &str| o.get(k).is_some_and(Value::is_string);
    let opt = |k: &str, ok: fn(&Value) -> bool| o.get(k).is_none_or(|v| v.is_null() || ok(v));
    let str_ok: fn(&Value) -> bool = Value::is_string;
    if !is_str("name") {
        return Some("name");
    }
    if !is_str("task") {
        return Some("task");
    }
    for (k, f) in [
        ("project", "project"),
        ("model", "model"),
        ("permissionMode", "permissionMode"),
        ("branch", "branch"),
        ("baseRef", "baseRef"),
        ("ticket", "ticket"),
    ] {
        if !opt(k, str_ok) {
            return Some(f);
        }
    }
    if !opt("worktree", Value::is_boolean) {
        return Some("worktree");
    }
    if !opt("after", |v| {
        v.as_array()
            .is_some_and(|a| a.iter().all(|n| n.as_i64().is_some()))
    }) {
        return Some("after");
    }
    None
}

/// Request-level failures (not an object, `steps` not an array) are a bare
/// "invalid params". A malformed step is `INVALID_INPUT` with
/// `detail: { step, field }`; a step that is not an object is `field: "step"`.
fn parse_params(params: Value) -> Result<SessionSpawnParams, AppError> {
    let bare = || AppError::new(ErrorCode::InvalidInput, "invalid params");
    let Some(Value::Array(raw)) = params.get("steps") else {
        return Err(bare());
    };
    let mut steps = Vec::with_capacity(raw.len());
    for (idx, v) in raw.iter().enumerate() {
        let i = idx + 1;
        let Some(o) = v.as_object() else {
            return Err(invalid(i, "step", "step must be an object"));
        };
        if let Some(f) = bad_field(o) {
            return Err(invalid(i, f, "step field is missing or has the wrong type"));
        }
        let step: SpawnStep = serde_json::from_value(v.clone())
            .map_err(|_| invalid(i, "step", "step is malformed"))?;
        steps.push(step);
    }
    Ok(SessionSpawnParams { steps })
}

pub(crate) fn session_spawn(
    gate: &dyn SpawnGate,
    caller: Option<&CallerSession>,
    params: Value,
) -> Result<Value, AppError> {
    let Some(caller) = caller else {
        return Err(AppError::new(
            ErrorCode::CliCallerRequired,
            "session spawn must be run by a Francois session",
        ));
    };
    let req = parse_params(params)?;
    validate(&req)?;
    let state = gate.submit(caller, req)?;
    serde_json::to_value(state).map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::gate::{DenyAllGate, SpawnRequestId, SpawnRequestState};
    use std::sync::{mpsc, Mutex};

    #[derive(Default)]
    struct Recorder(Mutex<Vec<SessionSpawnParams>>);
    impl SpawnGate for Recorder {
        fn submit(
            &self,
            _c: &CallerSession,
            req: SessionSpawnParams,
        ) -> Result<SpawnRequestState, AppError> {
            self.0.lock().unwrap().push(req);
            Ok(SpawnRequestState::AwaitingApproval {
                request_id: "r1".into(),
            })
        }
        fn state(
            &self,
            _: &CallerSession,
            _: &SpawnRequestId,
        ) -> Result<SpawnRequestState, AppError> {
            unreachable!()
        }
        fn subscribe(&self) -> mpsc::Receiver<SpawnRequestState> {
            unreachable!()
        }
    }

    fn caller() -> CallerSession {
        CallerSession {
            session_id: "s1".into(),
        }
    }

    fn run(gate: &dyn SpawnGate, params: Value) -> Result<Value, AppError> {
        session_spawn(gate, Some(&caller()), params)
    }

    fn err_of(params: Value) -> Value {
        let g = Recorder::default();
        let e = run(&g, params).unwrap_err();
        assert!(g.0.lock().unwrap().is_empty(), "bad shape reached the gate");
        serde_json::to_value(e).unwrap()
    }

    fn step(name: &str) -> Value {
        json!({ "name": name, "task": "do it" })
    }

    fn assert_invalid(params: Value, step: u64, field: &str) {
        let e = err_of(params);
        assert_eq!(e["code"], "INVALID_INPUT");
        assert_eq!(e["detail"], json!({ "step": step, "field": field }));
    }

    #[test]
    fn anonymous_caller_is_refused_before_anything_else() {
        let g = Recorder::default();
        let e = session_spawn(&g, None, json!("garbage")).unwrap_err();
        let v = serde_json::to_value(e).unwrap();
        assert_eq!(v["code"], "CLI_CALLER_REQUIRED");
        assert_eq!(
            v["message"],
            "session spawn must be run by a Francois session"
        );
        assert!(g.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_valid_request_reaches_the_gate_and_its_state_is_relayed() {
        let g = Recorder::default();
        let r = run(
            &g,
            json!({ "steps": [step("a"), json!({
            "name": "b", "task": "t", "after": [1], "permissionMode": "bypassPermissions",
            "model": "x", "project": "p", "worktree": true, "branch": "b", "baseRef": "main" })] }),
        )
        .unwrap();
        assert_eq!(r, json!({ "requestId": "r1", "state": "awaitingApproval" }));
        let seen = g.0.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].steps.len(), 2);
        assert_eq!(
            seen[0].steps[1].permission_mode.as_deref(),
            Some("bypassPermissions")
        );
    }

    #[test]
    fn deny_all_error_is_relayed_verbatim() {
        let e = run(&DenyAllGate, json!({ "steps": [step("a")] })).unwrap_err();
        let v = serde_json::to_value(e).unwrap();
        assert_eq!(v["code"], "CLI_CAPABILITY_DENIED");
        assert_eq!(
            v["message"],
            "session spawn is not enabled for this session"
        );
    }

    #[test]
    fn unknown_fields_such_as_parent_are_ignored() {
        let g = Recorder::default();
        run(&g, json!({ "parent": "x", "steps": [{ "name": "a", "task": "t", "parent": "y", "zzz": 1 }] }))
            .unwrap();
        assert_eq!(g.0.lock().unwrap().len(), 1);
    }

    #[test]
    fn request_level_bad_shape_is_bare_invalid_params() {
        for p in [json!(null), json!([]), json!({}), json!({ "steps": "x" })] {
            let e = err_of(p);
            assert_eq!(e["code"], "INVALID_INPUT");
            assert_eq!(e["message"], "invalid params");
            assert!(e.get("detail").is_none());
        }
    }

    #[test]
    fn per_step_type_errors_name_the_step_and_field() {
        let cases = [
            (json!({ "steps": [{ "name": "a" }] }), 1, "task"),
            (
                json!({ "steps": [step("ok"), { "name": 1, "task": "t" }] }),
                2,
                "name",
            ),
            (json!({ "steps": [{ "task": "t" }] }), 1, "name"),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "after": ["1"] }] }),
                1,
                "after",
            ),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "after": [1.0] }] }),
                1,
                "after",
            ),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "after": 1 }] }),
                1,
                "after",
            ),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "permissionMode": 7 }] }),
                1,
                "permissionMode",
            ),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "worktree": "yes" }] }),
                1,
                "worktree",
            ),
            (
                json!({ "steps": [{ "name": "a", "task": "t", "model": 3 }] }),
                1,
                "model",
            ),
            (json!({ "steps": [step("a"), "nope"] }), 2, "step"),
        ];
        for (p, s, f) in cases {
            assert_invalid(p, s, f);
        }
    }

    #[test]
    fn step_count_must_be_1_to_32() {
        assert_invalid(json!({ "steps": [] }), 0, "steps");
        let many: Vec<Value> = (0..33).map(|i| step(&format!("s{i}"))).collect();
        assert_invalid(json!({ "steps": many }), 0, "steps");
        for n in [1, 16, 17, 32] {
            let ok: Vec<Value> = (0..n).map(|i| step(&format!("s{i}"))).collect();
            assert!(
                run(&Recorder::default(), json!({ "steps": ok })).is_ok(),
                "{n}"
            );
        }
    }

    /// jira-epic-cohorte FR-28: a ticket step carries `name`, `ticket`, `task` and `after`; the
    /// five fields that are cohorte's are refused, naming the field.
    #[test]
    fn a_ticket_step_refuses_the_fields_cohorte_owns() {
        let t = |extra: Value| {
            let mut s = json!({ "name": "a", "task": "why", "ticket": "ORB-412" });
            for (k, v) in extra.as_object().unwrap() {
                s[k] = v.clone();
            }
            json!({ "steps": [s] })
        };
        assert!(run(&Recorder::default(), t(json!({}))).is_ok());
        assert!(run(&Recorder::default(), t(json!({ "project": "orbit" }))).is_ok());
        for (field, v) in [
            ("model", json!("opus")),
            ("permissionMode", json!("default")),
            ("worktree", json!(false)),
            ("branch", json!("feat/x")),
            ("baseRef", json!("main")),
        ] {
            assert_invalid(t(json!({ field: v })), 1, field);
        }
        for bad in [
            json!("orb-412"),
            json!("ORB-0"),
            json!("ORB-1; rm -rf /"),
            json!(7),
        ] {
            assert_invalid(t(json!({ "ticket": bad })), 1, "ticket");
        }
    }

    #[test]
    fn task_must_be_non_empty_and_at_most_32_kib_in_bytes() {
        assert_invalid(json!({ "steps": [{ "name": "a", "task": "" }] }), 1, "task");
        let at = "x".repeat(32 * 1024);
        assert!(run(
            &Recorder::default(),
            json!({ "steps": [{ "name": "a", "task": at }] })
        )
        .is_ok());
        let over = "x".repeat(32 * 1024 + 1);
        assert_invalid(
            json!({ "steps": [step("ok"), { "name": "a", "task": over }] }),
            2,
            "task",
        );
        // 16385 two-byte chars: 16385 chars but 32770 bytes.
        let wide = "é".repeat(16 * 1024 + 1);
        assert_invalid(
            json!({ "steps": [{ "name": "a", "task": wide }] }),
            1,
            "task",
        );
    }

    #[test]
    fn names_follow_the_pattern() {
        let long_ok = format!("a{}", "b".repeat(47));
        let long_bad = format!("a{}", "b".repeat(48));
        for good in ["a", "0", "a.b_c-d", long_ok.as_str()] {
            assert!(
                run(&Recorder::default(), json!({ "steps": [step(good)] })).is_ok(),
                "{good}"
            );
        }
        for bad in [
            "",
            "A",
            "-a",
            ".a",
            "_a",
            "a b",
            "a/b",
            "é",
            long_bad.as_str(),
        ] {
            assert_invalid(json!({ "steps": [step(bad)] }), 1, "name");
        }
    }

    #[test]
    fn names_are_unique_within_the_request() {
        assert_invalid(
            json!({ "steps": [step("a"), step("b"), step("a")] }),
            3,
            "name",
        );
    }

    #[test]
    fn after_names_strictly_earlier_one_based_steps() {
        let with = |after: Value| {
            json!({ "steps": [step("a"), step("b"),
            { "name": "c", "task": "t", "after": after }] })
        };
        for ok in [json!([]), json!([1]), json!([2, 1])] {
            assert!(run(&Recorder::default(), with(ok)).is_ok());
        }
        for bad in [
            json!([0]),
            json!([3]),
            json!([4]),
            json!([-1]),
            json!([1, 3]),
        ] {
            assert_invalid(with(bad), 3, "after");
        }
        // forward reference from step 1
        assert_invalid(
            json!({ "steps": [{ "name": "a", "task": "t", "after": [2] }, step("b")] }),
            1,
            "after",
        );
    }

    #[test]
    fn permission_mode_is_one_of_the_union() {
        for m in [
            "default",
            "plan",
            "acceptEdits",
            "auto",
            "bypassPermissions",
        ] {
            let p = json!({ "steps": [{ "name": "a", "task": "t", "permissionMode": m }] });
            assert!(run(&Recorder::default(), p).is_ok(), "{m}");
        }
        assert_invalid(
            json!({ "steps": [{ "name": "a", "task": "t", "permissionMode": "yolo" }] }),
            1,
            "permissionMode",
        );
    }
}
