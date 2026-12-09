//! cli-companion FR-16/FR-17/FR-18: the read-only view of the session registry
//! the `francois` CLI server needs. A child of `session` so it can read the
//! private `Session` fields without widening any of them.
//!
//! The registry is a `HashMap`, so it has no creation order of its own. The
//! order served is `(started_at, id)` — `started_at` is the session's creation
//! (or, for a reopened one, load) time in epoch ms; the id breaks same-ms ties
//! so the order is at least stable between calls.
//!
//! cli-companion FR-19/FR-20 (FRAN-13): `cli_session_state` is what
//! `session.status` / `session.wait` read, and `CliChangeSignal` is how a wait
//! learns that a session moved — bumped from `session::emit` on every
//! `session.status` / `session.meta` / `session.removed`, so the waiter never
//! holds the sessions lock while it sleeps.

use super::status::{is_busy, AWAITING_APPROVAL, AWAITING_INPUT};
use super::{Engine, Session};
use serde_json::Value;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// One tracked session as the CLI server sees it.
pub struct CliSessionRow {
    pub id: String,
    pub name: String,
    pub cwd: String,
    /// The serialized `SessionMeta`, exactly what `session_list` would send.
    pub meta: Value,
}

/// A session's state as `session.status` reports it (FR-19).
pub struct CliSessionState {
    /// The serialized `SessionMeta`.
    pub meta: Value,
    /// A pending approval or question.
    pub waiting_on_user: bool,
    /// FR-20: not busy, or parked on the user — a waiter may return.
    pub settled: bool,
    /// Agents whose status is `running`.
    pub agents_running: usize,
}

/// A generation counter + condvar: "some session's state changed". Waiters
/// read the generation, take their snapshot (outside this mutex), then sleep
/// while the generation is unchanged.
#[derive(Default)]
pub struct CliChangeSignal {
    generation: Mutex<u64>,
    changed: Condvar,
}

impl CliChangeSignal {
    pub fn generation(&self) -> u64 {
        *self.generation.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn bump(&self) {
        let mut g = self.generation.lock().unwrap_or_else(|p| p.into_inner());
        *g = g.wrapping_add(1);
        drop(g);
        self.changed.notify_all();
    }

    /// Sleep until the generation differs from `seen` or `timeout` passes;
    /// returns the generation then. Holds only this signal's own mutex.
    pub fn wait_past(&self, seen: u64, timeout: Duration) -> u64 {
        let g = self.generation.lock().unwrap_or_else(|p| p.into_inner());
        let (g, _) = self
            .changed
            .wait_timeout_while(g, timeout, |g| *g == seen)
            .unwrap_or_else(|p| p.into_inner());
        *g
    }
}

/// Whether a session event can change what `session.wait` sees.
pub(crate) fn moves_cli_state(ev: &super::events::SessionEvent) -> bool {
    use super::events::SessionEvent as E;
    matches!(ev, E::Status { .. } | E::Meta { .. } | E::Removed { .. })
}

impl Engine {
    pub fn cli_changes(&self) -> &CliChangeSignal {
        &self.cli_changes
    }

    /// One session's FR-19 state, under one sessions-lock pass. `None` when no
    /// such session exists.
    pub fn cli_session_state(
        &self,
        session_id: &str,
        accounts: &dyn crate::account::AccountKinds,
    ) -> Option<CliSessionState> {
        self.with_session(session_id, |s| state_of(s, accounts))
    }

    /// Every tracked session in creation order. One pass under the sessions
    /// lock, no I/O (same shape as `session_list`, minus its event re-emit).
    pub fn cli_rows(&self, accounts: &dyn crate::account::AccountKinds) -> Vec<CliSessionRow> {
        let mut rows: Vec<(u64, CliSessionRow)> = {
            let map = self.sessions_guard();
            map.values().map(|s| row(s, accounts)).collect()
        };
        rows.sort_by(|(a, ra), (b, rb)| a.cmp(b).then_with(|| ra.id.cmp(&rb.id)));
        rows.into_iter().map(|(_, r)| r).collect()
    }

    /// The agents of a session in first-seen order (`agents_list`'s order),
    /// serialized. `None` when no such session exists.
    pub fn cli_agents(&self, session_id: &str) -> Option<Vec<Value>> {
        self.with_session(session_id, |s| {
            s.agent_order
                .iter()
                .filter_map(|id| s.agents.get(id))
                .map(|a| serde_json::to_value(a).unwrap_or(Value::Null))
                .collect()
        })
    }
}

fn state_of(s: &Session, accounts: &dyn crate::account::AccountKinds) -> CliSessionState {
    let waiting_on_user = matches!(s.status.as_str(), AWAITING_APPROVAL | AWAITING_INPUT);
    CliSessionState {
        meta: serde_json::to_value(s.meta(accounts)).unwrap_or(Value::Null),
        waiting_on_user,
        settled: waiting_on_user || !is_busy(&s.status),
        agents_running: s.agents.values().filter(|a| a.status == "running").count(),
    }
}

fn row(s: &Session, accounts: &dyn crate::account::AccountKinds) -> (u64, CliSessionRow) {
    let meta = s.meta(accounts);
    (
        s.started_at,
        CliSessionRow {
            id: s.id.clone(),
            name: s.name.clone(),
            cwd: s.cwd.clone(),
            meta: serde_json::to_value(meta).unwrap_or(Value::Null),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::{fake_accounts, mint_agent, test_engine_with, test_session};
    use std::sync::Arc;
    use std::time::Instant;

    fn state(status: &str) -> CliSessionState {
        let mut s = test_session();
        s.id = "s".into();
        s.status = status.into();
        test_engine_with(s)
            .cli_session_state("s", &fake_accounts())
            .expect("session exists")
    }

    #[test]
    fn settled_is_not_busy_or_parked_on_the_user() {
        for (status, waiting, settled) in [
            ("starting", false, false),
            ("running", false, false),
            ("awaiting_approval", true, true),
            ("awaiting_input", true, true),
            ("idle", false, true),
            ("done", false, true),
            ("error", false, true),
        ] {
            let st = state(status);
            assert_eq!(st.waiting_on_user, waiting, "{status}");
            assert_eq!(st.settled, settled, "{status}");
            assert_eq!(st.meta["status"], status);
        }
    }

    #[test]
    fn agents_running_counts_only_running_agents_and_a_miss_is_none() {
        let mut s = test_session();
        s.id = "s".into();
        mint_agent(&mut s, "a1", "first", "t1", false);
        mint_agent(&mut s, "a2", "second", "t2", false);
        s.agents.get_mut("a2").unwrap().status = "done".into();
        let engine = test_engine_with(s);
        let st = engine.cli_session_state("s", &fake_accounts()).unwrap();
        assert_eq!(st.agents_running, 1);
        assert!(engine.cli_session_state("nope", &fake_accounts()).is_none());
    }

    #[test]
    fn only_status_meta_and_removal_events_move_the_cli_state() {
        use crate::session::events::SessionEvent as E;
        let status = E::Status {
            session_id: "s".into(),
            status: "idle".into(),
        };
        let removed = E::Removed {
            session_id: "s".into(),
        };
        let meta = E::Meta {
            meta: test_session().meta(&fake_accounts()),
        };
        assert!(moves_cli_state(&status));
        assert!(moves_cli_state(&removed));
        assert!(moves_cli_state(&meta));
        assert!(!moves_cli_state(&E::MessageUser {
            session_id: "s".into(),
            block_id: "b".into(),
            text: "hi".into(),
        }));
    }

    #[test]
    fn a_bump_wakes_a_waiter_and_a_quiet_signal_times_out() {
        let signal = Arc::new(CliChangeSignal::default());
        let seen = signal.generation();
        let t = Instant::now();
        assert_eq!(signal.wait_past(seen, Duration::from_millis(30)), seen);
        assert!(t.elapsed() >= Duration::from_millis(30));

        let s2 = signal.clone();
        let bumper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            s2.bump();
        });
        let t = Instant::now();
        assert_eq!(signal.wait_past(seen, Duration::from_secs(10)), seen + 1);
        assert!(t.elapsed() < Duration::from_secs(5));
        bumper.join().unwrap();
    }

    #[test]
    fn rows_are_in_creation_order_and_carry_the_serialized_meta() {
        let mut a = test_session();
        a.id = "a".into();
        a.started_at = 30;
        let mut b = test_session();
        b.id = "b".into();
        b.started_at = 10;
        let engine = test_engine_with(a);
        engine.sessions_guard().insert("b".into(), b);
        let rows = engine.cli_rows(&fake_accounts());
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["b", "a"]);
        assert_eq!(rows[0].meta["id"], "b");
        assert_eq!(rows[0].meta["startedAt"], 10);
    }

    #[test]
    fn agents_come_back_in_first_seen_order_and_a_miss_is_none() {
        let mut s = test_session();
        s.id = "s".into();
        mint_agent(&mut s, "a1", "first", "t1", false);
        mint_agent(&mut s, "a2", "second", "t2", false);
        let engine = test_engine_with(s);
        let agents = engine.cli_agents("s").expect("session exists");
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[0]["id"], "a1");
        assert_eq!(agents[1]["id"], "a2");
        assert!(engine.cli_agents("nope").is_none());
    }
}
