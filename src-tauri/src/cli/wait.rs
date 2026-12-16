//! cli-companion FR-19 `session.status` and FR-20 `session.wait` (FRAN-13).
//!
//! Both take the authenticated caller's own session id as `own`. Until
//! FRAN-12 authenticates callers, dispatch passes `None` (anonymous).
//!
//! `session.wait` is a bounded long-poll: it re-reads the sessions whenever
//! session-engine signals a status/meta/removal change, with a `BACKSTOP`
//! re-check so a status write that emits nothing cannot stall it. No lock is
//! held while it sleeps — only the change signal's own mutex, released by the
//! condvar.

use super::gate::{CallerSession, SpawnRequestState};
use super::{Host, SessionState};
use crate::ipc::{AppError, ErrorCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// FR-20: default wait, and the clamp. Claude Code's Bash tool kills a command
/// at 120 s by default and 600 s at most.
pub(crate) const DEFAULT_TIMEOUT_MS: u64 = 110_000;
pub(crate) const MIN_TIMEOUT_MS: u64 = 1_000;
pub(crate) const MAX_TIMEOUT_MS: u64 = 540_000;
/// FR-20: at most 16 sessions per wait.
pub(crate) const MAX_WAIT_SESSIONS: usize = 16;
/// Re-check floor when no change is signalled (FR-20: never faster than 250 ms).
pub(crate) const BACKSTOP: Duration = Duration::from_millis(500);

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionStatusParams {
    session_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionWaitParams {
    session_ids: Option<Vec<String>>,
    request_id: Option<String>,
    timeout_ms: Option<f64>,
}

fn invalid(message: &str) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

fn not_found(id: &str) -> AppError {
    AppError::new(ErrorCode::SessionNotFound, format!("no such session: {id}"))
}

fn parse<T: for<'de> Deserialize<'de> + Default>(params: Value) -> Result<T, AppError> {
    if params.is_null() {
        return Ok(T::default());
    }
    serde_json::from_value(params).map_err(|_| invalid("invalid params"))
}

/// `SessionStatusResult`.
fn status_json(s: SessionState) -> Value {
    let mut out = json!({
        "session": s.meta,
        "waitingOnUser": s.waiting_on_user,
        "agentsRunning": s.agents_running,
    });
    // jira-epic-cohorte FR-31: read only, and `waitingOnUser` still speaks of the session itself.
    if let Some(c) = s.cohorte {
        out["cohorte"] = c;
    }
    if let Some(e) = s.epic {
        out["epic"] = Value::Array(e);
    }
    out
}

/// FR-19: `sessionId` (exact) -> the caller's own session -> `INVALID_INPUT`
/// (no cwd step).
pub(crate) fn session_status(
    host: &dyn Host,
    own: Option<&str>,
    params: Value,
) -> Result<Value, AppError> {
    let p: SessionStatusParams = parse(params)?;
    let id = match (p.session_id.as_deref(), own) {
        (Some(id), _) | (None, Some(id)) => id,
        (None, None) => return Err(invalid("session.status requires sessionId")),
    };
    host.session_state(id)
        .map(status_json)
        .ok_or_else(|| not_found(id))
}

/// FR-20: the requested timeout, defaulted and clamped.
pub(crate) fn clamp_timeout(ms: Option<f64>) -> Duration {
    let ms = ms.map_or(DEFAULT_TIMEOUT_MS as f64, |m| m.trunc());
    Duration::from_millis(ms.clamp(MIN_TIMEOUT_MS as f64, MAX_TIMEOUT_MS as f64) as u64)
}

pub(crate) fn session_wait(
    host: &dyn Host,
    own: Option<&str>,
    params: Value,
) -> Result<Value, AppError> {
    let p: SessionWaitParams = parse(params)?;
    let ids = match (p.session_ids, p.request_id) {
        (Some(ids), None) => ids,
        (None, Some(request_id)) => {
            return wait_request(host, own, &request_id, clamp_timeout(p.timeout_ms))
        }
        _ => {
            return Err(invalid(
                "session.wait requires exactly one of sessionIds or requestId",
            ))
        }
    };
    if ids.is_empty() || ids.len() > MAX_WAIT_SESSIONS {
        return Err(invalid("session.wait takes 1 to 16 sessionIds"));
    }
    let mut unique: Vec<String> = Vec::with_capacity(ids.len());
    for id in ids {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    // An unknown id up front is an error; one that vanishes later is `removed`.
    if let Some(missing) = unique.iter().find(|id| host.session_state(id).is_none()) {
        return Err(not_found(missing));
    }
    Ok(wait_for(
        host,
        &unique,
        clamp_timeout(p.timeout_ms),
        BACKSTOP,
    ))
}

/// FR-20 `requestId` form: only the request's authenticated owner may wait
/// (the gate's `state` refuses anyone else with `CLI_CALLER_INVALID`).
/// Returns as soon as the request leaves `awaitingApproval`, or at the timeout
/// with its current state. The gate pushes every state change on a
/// subscription taken BEFORE the first read, so a decision landing in between
/// is never missed; `BACKSTOP` re-reads cover a gate that drops its senders.
fn wait_request(
    host: &dyn Host,
    own: Option<&str>,
    request_id: &str,
    timeout: Duration,
) -> Result<Value, AppError> {
    let Some(own) = own else {
        return Err(AppError::new(
            ErrorCode::CliCallerRequired,
            "waiting on a spawn request must be done by a Francois session",
        ));
    };
    let gate = host.spawn_gate();
    let caller = CallerSession {
        session_id: own.to_string(),
    };
    let id = request_id.to_string();
    let rx = gate.subscribe();
    let deadline = Instant::now() + timeout;
    let to_json = |s: SpawnRequestState| {
        serde_json::to_value(s).map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))
    };
    loop {
        let state = gate.state(&caller, &id)?;
        let now = Instant::now();
        if !matches!(state, SpawnRequestState::AwaitingApproval { .. }) || now >= deadline {
            return to_json(state);
        }
        let slice = (deadline - now).min(BACKSTOP);
        match rx.recv_timeout(slice) {
            Ok(s)
                if s.request_id() == &id
                    && !matches!(s, SpawnRequestState::AwaitingApproval { .. }) =>
            {
                return to_json(s)
            }
            Ok(_) | Err(mpsc::RecvTimeoutError::Timeout) => {}
            // No more pushes: fall back to sleeping out the slice between reads.
            Err(mpsc::RecvTimeoutError::Disconnected) => std::thread::sleep(slice),
        }
    }
}

/// Wait until every id is settled (or removed), or `timeout` passes.
pub(crate) fn wait_for(
    host: &dyn Host,
    ids: &[String],
    timeout: Duration,
    backstop: Duration,
) -> Value {
    let deadline = Instant::now() + timeout;
    loop {
        // Generation first, then the snapshot: a change landing in between
        // makes the wait below return at once instead of being missed.
        let seen = host.change_generation();
        let mut sessions = Vec::with_capacity(ids.len());
        let mut removed = Vec::new();
        let mut settled = true;
        for id in ids {
            match host.session_state(id) {
                Some(s) => {
                    settled &= s.settled;
                    sessions.push(status_json(s));
                }
                None => removed.push(id.clone()),
            }
        }
        let now = Instant::now();
        let timed_out = now >= deadline;
        if settled || timed_out {
            let mut out = json!({ "timedOut": !settled && timed_out, "sessions": sessions });
            if !removed.is_empty() {
                out["removed"] = json!(removed);
            }
            return out;
        }
        host.wait_change(seen, (deadline - now).min(backstop));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::testutil::FakeHost;
    use std::sync::Arc;

    fn host() -> Arc<FakeHost> {
        let h = FakeHost::default();
        h.set_state("s1", "idle");
        h.set_state("s2", "running");
        h.set_state("s3", "awaiting_approval");
        Arc::new(h)
    }

    #[test]
    fn status_by_id_reports_the_meta_waiting_and_agents() {
        let h = host();
        let r = session_status(&*h, None, json!({ "sessionId": "s3" })).unwrap();
        assert_eq!(r["session"]["id"], "s3");
        assert_eq!(r["session"]["status"], "awaiting_approval");
        assert_eq!(r["waitingOnUser"], true);
        assert_eq!(r["agentsRunning"], 0);
    }

    #[test]
    fn status_carries_cohorte_and_epic_only_when_there_are_some() {
        let state = |cohorte: Option<Value>, epic: Option<Vec<Value>>| SessionState {
            meta: json!({ "id": "h" }),
            waiting_on_user: false,
            settled: true,
            agents_running: 0,
            cohorte,
            epic,
        };
        let plain = status_json(state(None, None));
        assert!(plain.get("cohorte").is_none() && plain.get("epic").is_none());
        let c = json!({ "key": "ORB-1", "cohorteId": "orb-1", "phase": "pr", "step": "active" });
        let host = status_json(state(
            Some(c.clone()),
            Some(vec![json!({ "key": "ORB-1" })]),
        ));
        assert_eq!(host["cohorte"], c);
        assert_eq!(host["epic"][0]["key"], "ORB-1");
        assert_eq!(host["waitingOnUser"], false);
    }

    #[test]
    fn status_defaults_to_the_callers_own_session_and_an_id_wins() {
        let h = host();
        let r = session_status(&*h, Some("s2"), Value::Null).unwrap();
        assert_eq!(r["session"]["id"], "s2");
        let r = session_status(&*h, Some("s2"), json!({ "sessionId": "s1" })).unwrap();
        assert_eq!(r["session"]["id"], "s1");
    }

    #[test]
    fn status_without_an_id_from_an_anonymous_caller_is_invalid_input() {
        let e = session_status(&*host(), None, json!({})).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn status_of_an_unknown_session_is_not_found() {
        let e = session_status(&*host(), None, json!({ "sessionId": "zz" })).unwrap_err();
        assert_eq!(e.code, ErrorCode::SessionNotFound);
    }

    #[test]
    fn wait_needs_exactly_one_selector_and_one_to_sixteen_ids() {
        let h = host();
        for params in [
            json!({}),
            Value::Null,
            json!({ "sessionIds": ["s1"], "requestId": "r" }),
            json!({ "sessionIds": [] }),
            json!({ "sessionIds": (0..17).map(|i| format!("s{i}")).collect::<Vec<_>>() }),
            json!({ "sessionIds": "s1" }),
        ] {
            let e = session_wait(&*h, None, params.clone()).unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput, "{params}");
        }
    }

    #[test]
    fn wait_on_an_unknown_id_is_not_found_up_front() {
        let e = session_wait(&*host(), None, json!({ "sessionIds": ["s1", "zz"] })).unwrap_err();
        assert_eq!(e.code, ErrorCode::SessionNotFound);
    }

    #[test]
    fn wait_on_a_request_needs_its_owner() {
        let e = session_wait(&*host(), None, json!({ "requestId": "r" })).unwrap_err();
        assert_eq!(e.code, ErrorCode::CliCallerRequired);
        // Another caller's request (no request is anyone's before FRAN-14).
        let e = session_wait(&*host(), Some("s1"), json!({ "requestId": "r" })).unwrap_err();
        assert_eq!(e.code, ErrorCode::CliCallerInvalid);
    }

    /// A gate holding one request `r` of `s1`, decided by `decide`.
    struct OneRequest {
        state: std::sync::Mutex<SpawnRequestState>,
        subs: std::sync::Mutex<Vec<mpsc::Sender<SpawnRequestState>>>,
    }
    impl OneRequest {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                state: std::sync::Mutex::new(SpawnRequestState::AwaitingApproval {
                    request_id: "r".into(),
                }),
                subs: Default::default(),
            })
        }
        fn decide(&self, s: SpawnRequestState) {
            *self.state.lock().unwrap() = s.clone();
            for tx in self.subs.lock().unwrap().iter() {
                let _ = tx.send(s.clone());
            }
        }
    }
    impl crate::cli::gate::SpawnGate for OneRequest {
        fn submit(
            &self,
            _: &CallerSession,
            _: crate::cli::gate::SessionSpawnParams,
        ) -> Result<SpawnRequestState, AppError> {
            unreachable!()
        }
        fn state(&self, c: &CallerSession, id: &String) -> Result<SpawnRequestState, AppError> {
            if c.session_id == "s1" && id == "r" {
                Ok(self.state.lock().unwrap().clone())
            } else {
                Err(AppError::new(ErrorCode::CliCallerInvalid, "not yours"))
            }
        }
        fn subscribe(&self) -> mpsc::Receiver<SpawnRequestState> {
            let (tx, rx) = mpsc::channel();
            self.subs.lock().unwrap().push(tx);
            rx
        }
    }

    fn host_with(gate: Arc<OneRequest>) -> Arc<FakeHost> {
        let h = FakeHost {
            gate: Some(gate),
            ..FakeHost::default()
        };
        Arc::new(h)
    }

    #[test]
    fn wait_on_a_request_returns_when_it_is_decided() {
        let gate = OneRequest::new();
        let h = host_with(gate.clone());
        let g2 = gate.clone();
        let t = Instant::now();
        let decider = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            g2.decide(SpawnRequestState::Denied {
                request_id: "r".into(),
                reason: Some("no".into()),
            });
        });
        let r = session_wait(
            &*h,
            Some("s1"),
            json!({ "requestId": "r", "timeoutMs": 5000 }),
        )
        .unwrap();
        decider.join().unwrap();
        assert_eq!(
            r,
            json!({ "requestId": "r", "state": "denied", "reason": "no" })
        );
        assert!(t.elapsed() < Duration::from_millis(2000));
    }

    #[test]
    fn wait_on_a_request_times_out_with_the_current_state() {
        let h = host_with(OneRequest::new());
        let r = session_wait(
            &*h,
            Some("s1"),
            json!({ "requestId": "r", "timeoutMs": 1000 }),
        )
        .unwrap();
        assert_eq!(r, json!({ "requestId": "r", "state": "awaitingApproval" }));
    }

    #[test]
    fn wait_on_someone_elses_request_is_refused() {
        let h = host_with(OneRequest::new());
        let e = session_wait(&*h, Some("s2"), json!({ "requestId": "r" })).unwrap_err();
        assert_eq!(e.code, ErrorCode::CliCallerInvalid);
    }

    #[test]
    fn the_timeout_defaults_to_110s_and_is_clamped() {
        assert_eq!(clamp_timeout(None), Duration::from_millis(110_000));
        assert_eq!(clamp_timeout(Some(5.0)), Duration::from_millis(1_000));
        assert_eq!(clamp_timeout(Some(-3.0)), Duration::from_millis(1_000));
        assert_eq!(clamp_timeout(Some(9e9)), Duration::from_millis(540_000));
        assert_eq!(clamp_timeout(Some(2_500.7)), Duration::from_millis(2_500));
    }

    #[test]
    fn already_settled_sessions_return_at_once() {
        let h = host();
        let t = Instant::now();
        let r = session_wait(&*h, None, json!({ "sessionIds": ["s1", "s3", "s1"] })).unwrap();
        assert!(t.elapsed() < Duration::from_secs(1));
        assert_eq!(r["timedOut"], false);
        let ids: Vec<&str> = r["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["session"]["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["s1", "s3"], "deduplicated, in request order");
        assert!(r.get("removed").is_none());
    }

    #[test]
    fn a_busy_session_times_out_with_timed_out_true() {
        let h = host();
        let r = wait_for(
            &*h,
            &["s1".into(), "s2".into()],
            Duration::from_millis(60),
            Duration::from_millis(20),
        );
        assert_eq!(r["timedOut"], true);
        assert_eq!(r["sessions"][1]["session"]["status"], "running");
    }

    fn wait_in_background(
        h: &Arc<FakeHost>,
        ids: &[&str],
    ) -> std::thread::JoinHandle<(Value, Duration)> {
        let h = h.clone();
        let ids: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
        std::thread::spawn(move || {
            let t = Instant::now();
            // A long backstop: only the change signal can wake it in time.
            let r = wait_for(&*h, &ids, Duration::from_secs(30), Duration::from_secs(30));
            (r, t.elapsed())
        })
    }

    #[test]
    fn a_status_change_wakes_the_wait_promptly() {
        let h = host();
        let waiter = wait_in_background(&h, &["s2"]);
        std::thread::sleep(Duration::from_millis(50));
        h.set_state("s2", "idle");
        let (r, took) = waiter.join().unwrap();
        assert_eq!(r["timedOut"], false);
        assert_eq!(r["sessions"][0]["session"]["status"], "idle");
        assert!(took < Duration::from_secs(5), "{took:?}");
    }

    #[test]
    fn waiting_on_the_user_counts_as_settled() {
        let h = host();
        let waiter = wait_in_background(&h, &["s2"]);
        std::thread::sleep(Duration::from_millis(50));
        h.set_state("s2", "awaiting_input");
        let (r, _) = waiter.join().unwrap();
        assert_eq!(r["sessions"][0]["waitingOnUser"], true);
        assert_eq!(r["timedOut"], false);
    }

    #[test]
    fn a_session_removed_mid_wait_is_reported_once_and_does_not_hang() {
        let h = host();
        let waiter = wait_in_background(&h, &["s1", "s2"]);
        std::thread::sleep(Duration::from_millis(50));
        h.remove("s2");
        let (r, took) = waiter.join().unwrap();
        assert_eq!(r["timedOut"], false);
        assert_eq!(r["removed"], json!(["s2"]));
        assert_eq!(r["sessions"].as_array().unwrap().len(), 1);
        assert!(took < Duration::from_secs(5));
    }

    #[test]
    fn a_missed_signal_is_caught_by_the_backstop() {
        let h = host();
        let h2 = h.clone();
        let waiter = std::thread::spawn(move || {
            wait_for(
                &*h2,
                &["s2".into()],
                Duration::from_secs(30),
                Duration::from_millis(30),
            )
        });
        std::thread::sleep(Duration::from_millis(50));
        h.set_state_silently("s2", "idle");
        assert_eq!(waiter.join().unwrap()["timedOut"], false);
    }
}
