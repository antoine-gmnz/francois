//! jira-multi-account FR-18: `jira-work.json` from before the ticket's site was part of its
//! identity. Such a record is under the bare issue id; it moves under `<site>/<id>` once its site
//! is known, and **stays as it is** — tried again at the next start — while it is not.
//!
//! Pure, and safe to run at any start: a key with a `/` is already migrated, and a record an older
//! version wrote in between is merged into the one that is there. That version also saves the
//! migrated records back without their `site`, which it does not know: the key gives it again.

use super::identity::{ticket_uid, TicketIdentity};
use super::work::{CriterionState, TicketWork};
use crate::jira::JiraWriteResult;
use std::collections::BTreeMap;

/// One loaded session and the ticket it works.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionTicket {
    pub session_id: String,
    pub ticket: TicketIdentity,
    pub key: String,
}

/// Moves every bare record whose site can be told. `sessions` is oldest first; `old_site` is the
/// old connection's (FR-10), when there is one. Returns whether the map changed.
pub fn migrate(
    map: &mut BTreeMap<String, TicketWork>,
    sessions: &[SessionTicket],
    old_site: Option<&str>,
) -> bool {
    let bare: Vec<String> = map.keys().filter(|k| !k.contains('/')).cloned().collect();
    let mut changed = false;
    for (uid, work) in map.iter_mut() {
        let Some((site, _)) = uid.split_once('/') else {
            continue;
        };
        if work.site.as_deref() != Some(site) {
            work.site = Some(site.to_string());
            changed = true;
        }
    }
    for id in bare {
        let Some(site) = site_of(&id, &map[&id], sessions, old_site) else {
            continue;
        };
        let Some(mut work) = map.remove(&id) else {
            continue;
        };
        let uid = ticket_uid(Some(&site), &id);
        // A session on another ticket of that id is not this record's.
        work.session_ids.retain(|s| {
            let known = sessions.iter().find(|t| t.session_id == *s);
            known.is_none_or(|t| t.ticket.uid() == uid)
        });
        work.site = Some(site);
        let work = match map.remove(&uid) {
            Some(there) => merge(there, work, sessions),
            None => work,
        };
        map.insert(uid, work);
        changed = true;
    }
    changed
}

/// The site a bare record belongs to: its own sessions say first, then the old connection's.
fn site_of(
    id: &str,
    work: &TicketWork,
    sessions: &[SessionTicket],
    old_site: Option<&str>,
) -> Option<String> {
    let listed: Vec<&SessionTicket> = sessions
        .iter()
        .filter(|s| s.ticket.ticket_id == id && work.session_ids.contains(&s.session_id))
        .collect();
    if listed.is_empty() {
        return old_site.map(str::to_string);
    }
    let sited: Vec<(&str, &str)> = listed
        .iter()
        .filter_map(|s| Some((s.ticket.site.as_deref()?, s.key.as_str())))
        .collect();
    // Sessions whose own ticket has no readable site: the bare id *is* their ticket's identity.
    let first = sited.first()?;
    let one_site = sited.iter().all(|(site, _)| *site == first.0);
    // The older version mixed two sites under one id: the record is the one whose key it holds.
    let by_key = || sited.iter().find(|(_, key)| *key == work.key);
    let chosen = if one_site {
        first
    } else {
        by_key().unwrap_or(first)
    };
    Some(chosen.0.to_string())
}

/// Both records of one ticket: nothing ticked in either is lost, and for each write kind the
/// latest result wins.
fn merge(there: TicketWork, from: TicketWork, sessions: &[SessionTicket]) -> TicketWork {
    let mut out = there;
    merge_criteria(&mut out.criteria, from.criteria);
    for id in from.session_ids {
        if !out.session_ids.contains(&id) {
            out.session_ids.push(id);
        }
    }
    let age = |id: &String| {
        let at = sessions.iter().position(|s| s.session_id == *id);
        at.unwrap_or(usize::MAX)
    };
    out.session_ids.sort_by_key(age);
    for w in from.last_writes {
        merge_write(&mut out.last_writes, w);
    }
    out.active_ms = out.active_ms.max(from.active_ms);
    out.pr = out.pr.or(from.pr);
    out
}

/// Each criterion of `from` ticks the one with the same text — used once, so two identical
/// criteria stay two — or is added when there is none.
fn merge_criteria(into: &mut Vec<CriterionState>, from: Vec<CriterionState>) {
    let known = into.len();
    let mut used = vec![false; known];
    for c in from {
        match (0..known).find(|i| !used[*i] && into[*i].text == c.text) {
            Some(i) => {
                used[i] = true;
                into[i].checked |= c.checked;
            }
            None => into.push(c),
        }
    }
}

fn merge_write(into: &mut Vec<JiraWriteResult>, w: JiraWriteResult) {
    match into.iter_mut().find(|o| o.kind == w.kind) {
        Some(o) if o.at >= w.at => {}
        Some(o) => *o = w,
        None => into.push(w),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::{JiraWriteKind, WriteOutcome};

    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";
    const OLD: &str = "old.atlassian.net";

    fn session(id: &str, site: Option<&str>, key: &str) -> SessionTicket {
        SessionTicket {
            session_id: id.into(),
            ticket: TicketIdentity::new(site, "10086"),
            key: key.into(),
        }
    }

    fn crit(text: &str, checked: bool) -> CriterionState {
        CriterionState {
            text: text.into(),
            checked,
            proposal: None,
        }
    }

    /// A record as the version before wrote it: no `site`, under the bare id.
    fn old_record(sessions: &[&str]) -> TicketWork {
        let mut w = TicketWork::new(&TicketIdentity::new(None, "10086"), "ORB-1");
        w.session_ids = sessions.iter().map(|s| s.to_string()).collect();
        w.criteria = vec![crit("a", true), crit("b", false)];
        w
    }

    fn map(entries: Vec<(&str, TicketWork)>) -> BTreeMap<String, TicketWork> {
        let own = |(k, w): (&str, TicketWork)| (k.to_string(), w);
        entries.into_iter().map(own).collect()
    }

    #[test]
    fn work_migration_prefers_the_sessions_site() {
        let mut m = map(vec![("10086", old_record(&["s1"]))]);
        let sessions = [session("s1", Some(A), "ORB-1")];
        assert!(migrate(&mut m, &sessions, Some(OLD)));
        let want = TicketWork {
            site: Some(A.into()),
            ..old_record(&["s1"])
        };
        assert_eq!(m, map(vec![("acme.atlassian.net/10086", want)]));
        // Once migrated, another start changes nothing.
        let before = m.clone();
        assert!(!migrate(&mut m, &sessions, Some(OLD)));
        assert_eq!(m, before);
    }

    #[test]
    fn no_session_means_the_old_connections_site() {
        // Its session is gone, or it works another ticket now.
        let other = SessionTicket {
            ticket: TicketIdentity::new(Some(B), "7"),
            ..session("s1", None, "WEB-7")
        };
        for sessions in [vec![], vec![other]] {
            let mut m = map(vec![("10086", old_record(&["s1"]))]);
            assert!(migrate(&mut m, &sessions, Some(OLD)));
            let w = &m["old.atlassian.net/10086"];
            assert_eq!(w.site.as_deref(), Some(OLD));
            assert!(w.criteria[0].checked);
        }
    }

    #[test]
    fn an_unresolved_entry_is_kept() {
        let mut m = map(vec![("10086", old_record(&[]))]);
        let before = m.clone();
        assert!(!migrate(&mut m, &[], None));
        assert_eq!(m, before);

        // A session whose own ticket has no site finds its record under the bare id.
        let mut m = map(vec![("10086", old_record(&["s1"]))]);
        let before = m.clone();
        assert!(!migrate(&mut m, &[session("s1", None, "ORB-1")], Some(OLD)));
        assert_eq!(m, before);
    }

    /// An older version keeps the keys it finds and drops the field it does not know.
    #[test]
    fn a_record_saved_by_an_older_version_gets_its_site_back() {
        let mut m = map(vec![("acme.atlassian.net/10086", old_record(&["s1"]))]);
        assert!(migrate(&mut m, &[], Some(OLD)));
        let w = &m["acme.atlassian.net/10086"];
        assert_eq!(w.site.as_deref(), Some(A));
        assert!(w.criteria[0].checked);
        assert!(!migrate(&mut m, &[], Some(OLD)));
    }

    #[test]
    fn two_sites_mixed_under_one_id_come_apart_by_the_records_key() {
        let sessions = [
            session("b", Some(B), "WEB-9"),
            session("a", Some(A), "ORB-1"),
        ];
        let mut m = map(vec![("10086", old_record(&["b", "a", "gone"]))]);
        assert!(migrate(&mut m, &sessions, Some(OLD)));
        assert_eq!(m.len(), 1);
        assert_eq!(m["acme.atlassian.net/10086"].session_ids, ["a", "gone"]);

        // No session has the record's key (the ticket moved): the oldest says.
        let mut moved = old_record(&["b", "a"]);
        moved.key = "NEW-3".into();
        let mut m = map(vec![("10086", moved)]);
        assert!(migrate(&mut m, &sessions, None));
        assert_eq!(m["client-b.atlassian.net/10086"].session_ids, ["b"]);
    }

    fn write(kind: JiraWriteKind, outcome: WriteOutcome, at: i64) -> JiraWriteResult {
        JiraWriteResult {
            kind,
            outcome,
            reason: None,
            error: None,
            at,
        }
    }

    #[test]
    fn a_merge_keeps_every_tick() {
        use JiraWriteKind::{HandBackComment, HandBackTransition, Worklog};
        use WriteOutcome::{Done, Failed};
        let mut there = old_record(&["s2"]);
        there.site = None; // dropped by the older version's save
        there.criteria = vec![crit("b", true), crit("a", false), crit("x", false)];
        there.last_writes = vec![
            write(HandBackTransition, Done, 5),
            write(HandBackComment, Failed, 5),
        ];
        // Written since by an older version.
        let mut old = old_record(&["s1", "s2"]);
        old.criteria = vec![crit("a", true), crit("b", false), crit("gone", true)];
        old.criteria.push(crit("x", false));
        old.criteria.push(crit("x", true));
        old.last_writes = vec![
            write(HandBackTransition, Failed, 4),
            write(HandBackComment, Done, 6),
            write(Worklog, Done, 1),
        ];
        let mut m = map(vec![("10086", old), ("acme.atlassian.net/10086", there)]);
        let sessions = [
            session("s1", Some(A), "ORB-1"),
            session("s2", Some(A), "ORB-1"),
        ];
        assert!(migrate(&mut m, &sessions, None));
        assert_eq!(m.len(), 1);
        let w = &m["acme.atlassian.net/10086"];
        assert_eq!(
            w.criteria,
            vec![
                crit("b", true),
                crit("a", true),
                crit("x", false),
                crit("gone", true),
                crit("x", true)
            ]
        );
        assert_eq!(w.site.as_deref(), Some(A));
        assert_eq!(w.session_ids, ["s1", "s2"]);
        assert_eq!(
            w.last_writes,
            vec![
                write(HandBackTransition, Done, 5),
                write(HandBackComment, Done, 6),
                write(Worklog, Done, 1)
            ]
        );
    }
}
