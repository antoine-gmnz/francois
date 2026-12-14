//! jira-multi-account FR-31 / FR-32: what one connection lets through of the list queries.
//!
//! * At most [`AT_ONCE`] run at a time. The cap is per connection: a slow site never holds
//!   another's place.
//! * Per mapping, a newer request replaces one still waiting (jira-tickets FR-5).
//! * When a query finds the account down, those that were already waiting behind it get its error
//!   and make no request: an account that is down costs one timeout, not one per project.

use super::tickets::superseded;
use crate::ipc::{AppError, ErrorCode};
use std::collections::HashMap;
use std::sync::{Condvar, Mutex, MutexGuard};

pub const AT_ONCE: usize = 2;

#[derive(Default)]
pub struct ListGate {
    state: Mutex<State>,
    freed: Condvar,
}

#[derive(Default)]
struct State {
    running: usize,
    turns: u64,
    /// Per Jira project key, the newest request's turn.
    latest: HashMap<String, u64>,
    /// The turns up to this one were waiting behind a query that found the account down.
    down: Option<(u64, AppError)>,
}

/// A place taken. Given back on drop.
pub struct Permit<'a> {
    gate: &'a ListGate,
    /// The last turn given when it was taken: who was waiting behind it.
    behind: u64,
}

impl ListGate {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Takes a place in the queue for a query on `key`. Never blocks.
    pub fn queue(&self, key: &str) -> u64 {
        let mut s = self.state();
        s.turns += 1;
        let turn = s.turns;
        s.latest.insert(key.to_string(), turn);
        drop(s);
        self.freed.notify_all(); // an older one on `key` has no reason to wait any more
        turn
    }

    /// Waits for the turn [`Self::queue`] gave. An error is why the query must not be sent.
    pub fn enter(&self, key: &str, turn: u64) -> Result<Permit<'_>, AppError> {
        let mut s = self.state();
        loop {
            if let Some((last, e)) = &s.down {
                if turn <= *last {
                    return Err(e.clone());
                }
            }
            if s.latest.get(key) != Some(&turn) {
                return Err(superseded());
            }
            if s.running < AT_ONCE {
                s.running += 1;
                return Ok(Permit {
                    gate: self,
                    behind: s.turns,
                });
            }
            s = self.freed.wait(s).unwrap_or_else(|p| p.into_inner());
        }
    }
}

impl Permit<'_> {
    /// The query failed with `e`. Said before the place is given back.
    pub fn failed(&self, e: &AppError) {
        if !account_down(e) {
            return;
        }
        let mut s = self.gate.state();
        if s.down.as_ref().is_none_or(|(last, _)| *last < self.behind) {
            s.down = Some((self.behind, e.clone()));
        }
    }
}

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        self.gate.state().running -= 1;
        self.gate.freed.notify_all();
    }
}

/// `401`, `429`, or no answer at all: every other request of the account would end the same way.
/// Anything else — a refused JQL, a `500` on one ticket — says nothing about the next one.
pub fn account_down(e: &AppError) -> bool {
    let status = e.detail.as_ref().and_then(|d| d.get("status"));
    match e.code {
        ErrorCode::JiraNotConnected => true,
        ErrorCode::JiraUnreachable => {
            status.is_none() || status.and_then(|s| s.as_u64()) == Some(429)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn unreachable(status: Option<u16>) -> AppError {
        let mut e = AppError::new(ErrorCode::JiraUnreachable, "x");
        e.detail = status.map(|s| json!({ "status": s }));
        e
    }

    fn is_superseded(r: Result<Permit<'_>, AppError>) -> bool {
        r.err().unwrap().detail.unwrap()["superseded"] == true
    }

    #[test]
    fn a_newer_request_replaces_one_still_waiting_on_its_mapping_only() {
        let gate = ListGate::default();
        let (orb, doc) = (gate.queue("ORB"), gate.queue("DOC"));
        let newer = gate.queue("ORB");
        assert!(is_superseded(gate.enter("ORB", orb)));
        let running = gate.enter("ORB", newer).unwrap();
        assert!(gate.enter("DOC", doc).is_ok());
        // Once it runs, a newer one does not stop it.
        gate.queue("ORB");
        drop(running);
    }

    #[test]
    fn those_waiting_behind_a_dead_account_get_its_error() {
        let gate = ListGate::default();
        let (a, b) = (gate.queue("A"), gate.queue("B"));
        let first = gate.enter("A", a).unwrap();
        // Asked for after it was sent: the account may have been reconnected meanwhile.
        let later = gate.queue("C");
        first.failed(&unreachable(None));
        drop(first);
        let e = gate.enter("B", b).err().unwrap();
        assert_eq!(e.code, ErrorCode::JiraUnreachable);
        assert!(gate.enter("C", later).is_ok());
    }

    #[test]
    fn only_an_account_that_is_down_stops_the_others() {
        let e = |code| AppError::new(code, "x");
        assert!(account_down(&e(ErrorCode::JiraNotConnected)));
        assert!(account_down(&unreachable(None)));
        assert!(account_down(&unreachable(Some(429))));
        assert!(!account_down(&unreachable(Some(503))));
        assert!(!account_down(&e(ErrorCode::JiraJqlInvalid)));
        assert!(!account_down(&e(ErrorCode::JiraOutputInvalid)));
    }

    #[test]
    fn a_third_waits_for_a_place() {
        let gate = ListGate::default();
        let turns: Vec<u64> = ["A", "B", "C"].iter().map(|k| gate.queue(k)).collect();
        let a = gate.enter("A", turns[0]).unwrap();
        let _b = gate.enter("B", turns[1]).unwrap();
        std::thread::scope(|s| {
            let third = s.spawn(|| gate.enter("C", turns[2]).is_ok());
            std::thread::sleep(std::time::Duration::from_millis(30));
            assert!(!third.is_finished());
            drop(a);
            assert!(third.join().unwrap());
        });
    }
}
