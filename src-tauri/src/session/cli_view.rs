//! cli-companion FR-16/FR-17/FR-18: the read-only view of the session registry
//! the `francois` CLI server needs. A child of `session` so it can read the
//! private `Session` fields without widening any of them.
//!
//! The registry is a `HashMap`, so it has no creation order of its own. The
//! order served is `(started_at, id)` — `started_at` is the session's creation
//! (or, for a reopened one, load) time in epoch ms; the id breaks same-ms ties
//! so the order is at least stable between calls.

use super::{Engine, Session};
use serde_json::Value;

/// One tracked session as the CLI server sees it.
pub struct CliSessionRow {
    pub id: String,
    pub name: String,
    pub cwd: String,
    /// The serialized `SessionMeta`, exactly what `session_list` would send.
    pub meta: Value,
}

impl Engine {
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
    use crate::session::testutil::{fake_accounts, mint_agent, test_engine_with, test_session};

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
