//! FR-20 / FR-26 / FR-27 (JI-7, FRAN-34): the ticket work record — one `TicketWork` per
//! ticket in `<appDataDir>/jira-work.json`, keyed by its uid (`<site>/<issue id>`,
//! jira-multi-account FR-16): two tickets of two sites share nothing, whatever their id and key.
//!
//! * The criteria checks live here, against each criterion's **text** (FR-26): when Jira's
//!   criteria change (`align`, run on every successful `jira_get`), a check survives only on an
//!   item whose text is unchanged.
//! * **Only the user ticks or unticks** (`set_criterion`). A session's proposal (FR-27,
//!   `apply_proposals`) is recorded beside its criterion and never touches `checked`.
//! * FR-39: the file holds ids, keys, session ids, check state and criteria strings only. A
//!   proposal's evidence is session output, not Jira text, but it is not on that list either, so
//!   proposals stay in memory (decision JI-7/3): they are lost on restart, the checks are not.
//!
//! This module and `settings.rs` are the only writers in `jira/` (the confidentiality test
//! exempts both); it never logs.

use super::work_migration::{migrate, SessionTicket};
use super::{JiraWriteResult, TicketIdentity};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// FR-20: the one work file, in the app data dir.
pub const WORK_FILE: &str = "jira-work.json";

/// contract `CriterionState.proposal` — a session says a criterion is (not) met, with evidence.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub session_id: String,
    pub met: bool,
    pub evidence: String,
    pub at: i64,
}

/// contract `CriterionState`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CriterionState {
    pub text: String,
    pub checked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<Proposal>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PrState {
    Open,
    Closed,
    Merged,
    Draft,
}

/// contract `TicketWork.pr` — FR-38's lookup (JI-8); `null` until then.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PrRef {
    pub url: String,
    pub number: u64,
    pub state: PrState,
}

/// contract `TicketWork`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TicketWork {
    pub ticket_id: String,
    /// As `TicketRef.site`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    pub key: String,
    /// Oldest first.
    pub session_ids: Vec<String>,
    pub criteria: Vec<CriterionState>,
    /// FR-35 (JI-8).
    #[serde(default)]
    pub active_ms: u64,
    #[serde(default)]
    pub pr: Option<PrRef>,
    #[serde(default)]
    pub last_writes: Vec<JiraWriteResult>,
}

impl TicketWork {
    pub fn new(ticket: &TicketIdentity, key: &str) -> Self {
        TicketWork {
            ticket_id: ticket.ticket_id.clone(),
            site: ticket.site.clone(),
            key: key.to_string(),
            session_ids: Vec::new(),
            criteria: Vec::new(),
            active_ms: 0,
            pr: None,
            last_writes: Vec::new(),
        }
    }
}

/// One item of a session's report (FR-27), already bounded by `report::parse`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ProposalInput {
    pub index: usize,
    pub met: bool,
    pub evidence: String,
}

// ---------- pure ----------

/// FR-26: the new criteria list, carrying over the check (and proposal) of an old item whose
/// text is **exactly** the same. Each old item is used at most once, in order, so two identical
/// criteria keep two independent checks.
pub fn align_criteria(old: &[CriterionState], texts: &[String]) -> Vec<CriterionState> {
    let mut used = vec![false; old.len()];
    texts
        .iter()
        .map(|text| {
            let hit = old
                .iter()
                .enumerate()
                .find(|(i, c)| !used[*i] && c.text == *text)
                .map(|(i, _)| i);
            match hit {
                Some(i) => {
                    used[i] = true;
                    old[i].clone()
                }
                None => CriterionState {
                    text: text.clone(),
                    checked: false,
                    proposal: None,
                },
            }
        })
        .collect()
}

/// FR-27: record each proposal under its criterion. Never changes `checked` — a `met: true`
/// proposal is something to confirm, not a tick. Out-of-range indices are ignored.
pub fn apply_proposals(
    work: &mut TicketWork,
    session_id: &str,
    proposals: &[ProposalInput],
    at: i64,
) {
    for p in proposals {
        if let Some(c) = work.criteria.get_mut(p.index) {
            c.proposal = Some(Proposal {
                session_id: session_id.to_string(),
                met: p.met,
                evidence: p.evidence.clone(),
                at,
            });
        }
    }
}

/// What reaches the disk (FR-39): no proposal evidence.
fn persisted(map: &BTreeMap<String, TicketWork>) -> BTreeMap<String, TicketWork> {
    map.iter()
        .map(|(id, w)| {
            let mut w = w.clone();
            for c in &mut w.criteria {
                c.proposal = None;
            }
            (id.clone(), w)
        })
        .collect()
}

/// Reads `jira-work.json`. Missing ⇒ empty; unreadable or not a work document ⇒ empty too: the
/// record is rebuilt from the live sessions and the next `jira_get`, and losing hand checks is
/// better than refusing every Jira surface. (Never silently overwritten: the next write replaces
/// it only after a user action changed something.)
pub fn load_work(dir: &Path) -> BTreeMap<String, TicketWork> {
    std::fs::read(dir.join(WORK_FILE))
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

pub fn save_work(dir: &Path, map: &BTreeMap<String, TicketWork>) -> Result<(), AppError> {
    let bytes = serde_json::to_vec_pretty(&persisted(map))
        .map_err(|_| AppError::new(ErrorCode::Internal, "Could not encode the ticket work."))?;
    std::fs::create_dir_all(dir)
        .and_then(|()| crate::fs_util::write_atomic(&dir.join(WORK_FILE), &bytes))
        .map_err(|_| AppError::new(ErrorCode::Internal, "Could not save the ticket work."))
}

fn not_found() -> AppError {
    AppError::new(
        ErrorCode::JiraTicketNotFound,
        "No work is recorded for this ticket.",
    )
}

// ---------- the store ----------

/// The records, loaded lazily from `dir` on first use. Every mutation persists before it
/// returns the record it produced (a failed write is the mutation's error).
#[derive(Default)]
pub struct WorkStore {
    inner: Mutex<Option<(PathBuf, BTreeMap<String, TicketWork>)>>,
}

impl WorkStore {
    fn with<T>(
        &self,
        dir: &Path,
        f: impl FnOnce(&mut BTreeMap<String, TicketWork>) -> Result<(T, bool), AppError>,
    ) -> Result<T, AppError> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if guard.as_ref().map(|(d, _)| d.as_path()) != Some(dir) {
            *guard = Some((dir.to_path_buf(), load_work(dir)));
        }
        let (_, map) = guard.as_mut().expect("loaded above");
        let (out, dirty) = f(map)?;
        if dirty {
            save_work(dir, map)?;
        }
        Ok(out)
    }

    /// jira-multi-account FR-18, once the sessions are loaded: the records saved before a ticket's
    /// site was part of its identity. Through this store, so nothing it holds is written over them.
    pub fn migrate(
        &self,
        dir: &Path,
        sessions: &[SessionTicket],
        old_site: Option<&str>,
    ) -> Result<(), AppError> {
        self.with(dir, |m| Ok(((), migrate(m, sessions, old_site))))
    }

    /// The record, or `None`.
    pub fn get(&self, dir: &Path, ticket: &TicketIdentity) -> Option<TicketWork> {
        self.with(dir, |m| Ok((m.get(&ticket.uid()).cloned(), false)))
            .ok()
            .flatten()
    }

    /// FR-20: create the record if needed and make `session_ids` the given list (oldest first).
    pub fn ensure(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        key: &str,
        session_ids: &[String],
    ) -> Result<TicketWork, AppError> {
        self.with(dir, |m| {
            let w = m
                .entry(ticket.uid())
                .or_insert_with(|| TicketWork::new(ticket, key));
            let dirty = w.session_ids != session_ids || w.key.is_empty();
            w.session_ids = session_ids.to_vec();
            Ok((w.clone(), dirty))
        })
    }

    /// FR-26: Jira's current criteria for a recorded ticket. `None` when there is no record or
    /// nothing changed.
    pub fn align(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        texts: &[String],
    ) -> Option<TicketWork> {
        self.with(dir, |m| {
            let Some(w) = m.get_mut(&ticket.uid()) else {
                return Ok((None, false));
            };
            let next = align_criteria(&w.criteria, texts);
            if next == w.criteria {
                return Ok((None, false));
            }
            w.criteria = next;
            Ok((Some(w.clone()), true))
        })
        .ok()
        .flatten()
    }

    /// FR-26: the user ticks or unticks one criterion.
    pub fn set_criterion(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        index: usize,
        checked: bool,
    ) -> Result<TicketWork, AppError> {
        self.with(dir, |m| {
            let w = m.get_mut(&ticket.uid()).ok_or_else(not_found)?;
            let c = w.criteria.get_mut(index).ok_or_else(|| {
                AppError::with_detail(
                    ErrorCode::InvalidInput,
                    "No such criterion.",
                    serde_json::json!({ "field": "index" }),
                )
            })?;
            let dirty = c.checked != checked;
            c.checked = checked;
            Ok((w.clone(), dirty))
        })
    }

    /// FR-27: a session's proposals, in memory only (`persisted` strips them).
    pub fn propose(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        session_id: &str,
        proposals: &[ProposalInput],
        at: i64,
    ) -> Result<TicketWork, AppError> {
        self.with(dir, |m| {
            let w = m.get_mut(&ticket.uid()).ok_or_else(not_found)?;
            apply_proposals(w, session_id, proposals, at);
            Ok((w.clone(), false))
        })
    }

    /// FR-20: a session is removed — dropped from its record, and the record with its last
    /// session. Returns the record if it survives.
    pub fn session_removed(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        session_id: &str,
    ) -> Option<TicketWork> {
        self.with(dir, |m| {
            let Some(w) = m.get_mut(&ticket.uid()) else {
                return Ok((None, false));
            };
            w.session_ids.retain(|s| s != session_id);
            if w.session_ids.is_empty() {
                m.remove(&ticket.uid());
                return Ok((None, true));
            }
            Ok((Some(w.clone()), true))
        })
        .ok()
        .flatten()
    }
    /// FR-36 (JI-8): the hand-back results land in `lastWrites` — the latest result per write
    /// kind, so a one-line Retry replaces that line's result and keeps the others. `None` when
    /// the ticket has no record or `writes` is empty.
    pub fn record_writes(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        writes: &[JiraWriteResult],
    ) -> Option<TicketWork> {
        self.with(dir, |m| {
            let Some(w) = m.get_mut(&ticket.uid()) else {
                return Ok((None, false));
            };
            if writes.is_empty() {
                return Ok((None, false));
            }
            w.last_writes
                .retain(|old| !writes.iter().any(|new| new.kind == old.kind));
            w.last_writes.extend(writes.iter().cloned());
            Ok((Some(w.clone()), true))
        })
        .ok()
        .flatten()
    }

    /// jira-cohorte-bridge (JI-10): the issue id of `site`'s record for `key`, when there is one —
    /// how a mirror failure before Jira answered still finds its ticket (a host session's record).
    pub fn id_for_key(&self, dir: &Path, site: &str, key: &str) -> Option<String> {
        self.with(dir, |m| {
            Ok((
                m.values()
                    .find(|w| w.site.as_deref() == Some(site) && w.key.eq_ignore_ascii_case(key))
                    .map(|w| w.ticket_id.clone()),
                false,
            ))
        })
        .ok()
        .flatten()
    }

    /// jira-cohorte-bridge FR-14 (JI-10): the mirror's results join `lastWrites` like the
    /// hand-back's — the record is created on first need for a ticket with no host session
    /// (no session listed; `ensure` sets them when one opens). `None` when `writes` is empty.
    pub fn record_mirror_writes(
        &self,
        dir: &Path,
        ticket: &TicketIdentity,
        key: &str,
        writes: &[JiraWriteResult],
    ) -> Option<TicketWork> {
        if writes.is_empty() {
            return None;
        }
        self.with(dir, |m| {
            let w = m
                .entry(ticket.uid())
                .or_insert_with(|| TicketWork::new(ticket, key));
            w.last_writes
                .retain(|old| !writes.iter().any(|new| new.kind == old.kind));
            w.last_writes.extend(writes.iter().cloned());
            Ok((Some(w.clone()), true))
        })
        .ok()
        .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::{JiraWriteKind, WriteOutcome};
    use serde_json::json;

    fn crit(text: &str, checked: bool) -> CriterionState {
        CriterionState {
            text: text.into(),
            checked,
            proposal: None,
        }
    }
    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";
    fn t(id: &str) -> TicketIdentity {
        TicketIdentity::new(Some(A), id)
    }
    fn texts(t: &[&str]) -> Vec<String> {
        t.iter().map(|s| s.to_string()).collect()
    }
    /// A fresh dir under the OS temp dir, removed on drop.
    struct Tmp(PathBuf);
    impl Tmp {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn tmp() -> Tmp {
        Tmp(std::env::temp_dir().join(format!("jira-work-{}", uuid::Uuid::new_v4())))
    }

    #[test]
    fn a_check_survives_only_on_an_unchanged_text() {
        let old = vec![crit("a", true), crit("b", true), crit("c", false)];
        let next = align_criteria(&old, &texts(&["c", "a", "b changed", "d"]));
        assert_eq!(
            next,
            vec![
                crit("c", false),
                crit("a", true),
                crit("b changed", false),
                crit("d", false)
            ]
        );
    }

    #[test]
    fn identical_texts_keep_independent_checks() {
        let old = vec![crit("x", true), crit("x", false)];
        assert_eq!(align_criteria(&old, &texts(&["x", "x"])), old);
        assert_eq!(align_criteria(&old, &texts(&["x"])), vec![crit("x", true)]);
    }

    #[test]
    fn a_met_proposal_never_ticks() {
        let mut w = TicketWork::new(&t("1"), "ORB-1");
        w.criteria = vec![crit("a", false), crit("b", true)];
        let props = vec![
            ProposalInput {
                index: 0,
                met: true,
                evidence: "auth.ts, test passes".into(),
            },
            ProposalInput {
                index: 1,
                met: false,
                evidence: "not yet".into(),
            },
            ProposalInput {
                index: 9,
                met: true,
                evidence: "ignored".into(),
            },
        ];
        apply_proposals(&mut w, "s1", &props, 5);
        assert!(
            !w.criteria[0].checked,
            "no criterion is ticked by a proposal"
        );
        assert!(
            w.criteria[1].checked,
            "an unmet proposal never unticks either"
        );
        assert_eq!(
            w.criteria[0].proposal.as_ref().unwrap().evidence,
            "auth.ts, test passes"
        );
        assert!(!w.criteria[1].proposal.as_ref().unwrap().met);
    }

    #[test]
    fn ticket_work_serde_round_trips_the_contract_shape() {
        let mut w = TicketWork::new(&t("10042"), "ORB-412");
        w.session_ids = vec!["s1".into()];
        w.criteria = vec![CriterionState {
            text: "a".into(),
            checked: true,
            proposal: Some(Proposal {
                session_id: "s1".into(),
                met: true,
                evidence: "e".into(),
                at: 3,
            }),
        }];
        let v = serde_json::to_value(&w).unwrap();
        assert_eq!(
            v,
            json!({
                "ticketId": "10042", "site": "acme.atlassian.net", "key": "ORB-412", "sessionIds": ["s1"],
                "criteria": [{ "text": "a", "checked": true,
                               "proposal": { "sessionId": "s1", "met": true, "evidence": "e", "at": 3 } }],
                "activeMs": 0, "pr": null, "lastWrites": []
            })
        );
        let back: TicketWork = serde_json::from_value(v).unwrap();
        assert_eq!(back, w);
        let pr: PrRef =
            serde_json::from_value(json!({ "url": "u", "number": 128, "state": "draft" })).unwrap();
        assert_eq!(pr.state, PrState::Draft);
    }

    #[test]
    fn checks_persist_but_proposals_do_not() {
        let dir = tmp();
        let store = WorkStore::default();
        store
            .ensure(dir.path(), &t("1"), "ORB-1", &["s1".into()])
            .unwrap();
        store
            .align(dir.path(), &t("1"), &texts(&["a", "b"]))
            .unwrap();
        store.set_criterion(dir.path(), &t("1"), 1, true).unwrap();
        let w = store
            .propose(
                &dir.0,
                &t("1"),
                "s1",
                &[ProposalInput {
                    index: 0,
                    met: true,
                    evidence: "e".into(),
                }],
                2,
            )
            .unwrap();
        assert!(w.criteria[0].proposal.is_some());

        let raw = std::fs::read_to_string(dir.path().join(WORK_FILE)).unwrap();
        assert!(!raw.contains("proposal"), "{raw}");
        let fresh = WorkStore::default();
        let back = fresh.get(dir.path(), &t("1")).unwrap();
        assert_eq!(back.criteria, vec![crit("a", false), crit("b", true)]);
        assert_eq!(back.session_ids, vec!["s1".to_string()]);
    }

    #[test]
    fn set_criterion_refuses_an_unknown_ticket_or_index() {
        let dir = tmp();
        let store = WorkStore::default();
        let e = store
            .set_criterion(dir.path(), &t("nope"), 0, true)
            .unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraTicketNotFound);
        store.ensure(dir.path(), &t("1"), "ORB-1", &[]).unwrap();
        let e = store
            .set_criterion(dir.path(), &t("1"), 0, true)
            .unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn untick_after_tick_and_align_returns_none_when_unchanged() {
        let dir = tmp();
        let store = WorkStore::default();
        store
            .ensure(dir.path(), &t("1"), "ORB-1", &["s".into()])
            .unwrap();
        assert!(store.align(dir.path(), &t("1"), &texts(&["a"])).is_some());
        assert!(store.align(dir.path(), &t("1"), &texts(&["a"])).is_none());
        assert!(store
            .align(dir.path(), &t("unknown"), &texts(&["a"]))
            .is_none());
        assert!(
            store
                .set_criterion(dir.path(), &t("1"), 0, true)
                .unwrap()
                .criteria[0]
                .checked
        );
        assert!(
            !store
                .set_criterion(dir.path(), &t("1"), 0, false)
                .unwrap()
                .criteria[0]
                .checked
        );
    }

    #[test]
    fn the_record_goes_with_its_last_session() {
        let dir = tmp();
        let store = WorkStore::default();
        store
            .ensure(dir.path(), &t("1"), "ORB-1", &["a".into(), "b".into()])
            .unwrap();
        let w = store.session_removed(dir.path(), &t("1"), "a").unwrap();
        assert_eq!(w.session_ids, vec!["b".to_string()]);
        assert!(store.session_removed(dir.path(), &t("1"), "b").is_none());
        assert!(store.get(dir.path(), &t("1")).is_none());
        assert!(WorkStore::default().get(dir.path(), &t("1")).is_none());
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
    fn hand_back_results_keep_the_latest_per_kind_and_persist() {
        use JiraWriteKind::{HandBackComment, HandBackTransition, Worklog};
        let dir = tmp();
        let store = WorkStore::default();
        assert!(store
            .record_writes(
                dir.path(),
                &t("1"),
                &[write(Worklog, WriteOutcome::Done, 1)]
            )
            .is_none());
        store
            .ensure(dir.path(), &t("1"), "ORB-1", &["s".into()])
            .unwrap();
        assert!(store.record_writes(dir.path(), &t("1"), &[]).is_none());
        store
            .record_writes(
                &dir.0,
                &t("1"),
                &[
                    write(HandBackTransition, WriteOutcome::Done, 1),
                    write(HandBackComment, WriteOutcome::Failed, 1),
                ],
            )
            .unwrap();
        // Retry re-runs the comment alone: its result replaces the failed one, the rest stay.
        let w = store
            .record_writes(
                &dir.0,
                &t("1"),
                &[write(HandBackComment, WriteOutcome::Done, 2)],
            )
            .unwrap();
        assert_eq!(
            w.last_writes,
            vec![
                write(HandBackTransition, WriteOutcome::Done, 1),
                write(HandBackComment, WriteOutcome::Done, 2),
            ]
        );
        let back = WorkStore::default().get(dir.path(), &t("1")).unwrap();
        assert_eq!(back.last_writes, w.last_writes);
    }

    #[test]
    fn an_unreadable_file_loads_as_empty() {
        let dir = tmp();
        std::fs::create_dir_all(dir.path()).unwrap();
        std::fs::write(dir.path().join(WORK_FILE), b"not json").unwrap();
        assert!(load_work(dir.path()).is_empty());
    }

    #[test]
    fn mirror_writes_create_the_record_without_a_session_and_keep_the_latest_per_kind() {
        let dir = tmp();
        let store = WorkStore::default();
        let w = |kind, at| JiraWriteResult {
            kind,
            outcome: WriteOutcome::Done,
            reason: None,
            error: None,
            at,
        };
        assert_eq!(
            store.record_mirror_writes(&dir.0, &t("1"), "ORB-1", &[]),
            None
        );
        let got = store
            .record_mirror_writes(
                &dir.0,
                &t("1"),
                "ORB-1",
                &[w(JiraWriteKind::MirrorTransition, 1)],
            )
            .unwrap();
        assert!(got.session_ids.is_empty());
        assert_eq!(got.key, "ORB-1");
        let got = store
            .record_mirror_writes(
                &dir.0,
                &t("1"),
                "ORB-1",
                &[
                    w(JiraWriteKind::MirrorTransition, 2),
                    w(JiraWriteKind::MirrorComment, 2),
                ],
            )
            .unwrap();
        assert_eq!(got.last_writes.len(), 2);
        assert!(got.last_writes.iter().all(|r| r.at == 2));
    }

    /// jira-multi-account FR-16: the same id **and** the same key on two sites.
    #[test]
    fn two_sites_same_id_keep_separate_records() {
        let dir = tmp();
        let store = WorkStore::default();
        let (a, b) = (
            TicketIdentity::new(Some(A), "10086"),
            TicketIdentity::new(Some(B), "10086"),
        );
        for (ticket, session) in [(&a, "sa"), (&b, "sb")] {
            store
                .ensure(dir.path(), ticket, "WEB-12", &[session.into()])
                .unwrap();
            store.align(dir.path(), ticket, &texts(&["x"])).unwrap();
        }
        store.set_criterion(dir.path(), &a, 0, true).unwrap();
        store.record_writes(
            dir.path(),
            &b,
            &[write(JiraWriteKind::Worklog, WriteOutcome::Done, 1)],
        );
        store.record_mirror_writes(
            dir.path(),
            &a,
            "WEB-12",
            &[write(
                JiraWriteKind::MirrorTransition,
                WriteOutcome::Done,
                2,
            )],
        );

        let back = WorkStore::default();
        let (wa, wb) = (
            back.get(dir.path(), &a).unwrap(),
            back.get(dir.path(), &b).unwrap(),
        );
        assert_eq!((wa.site.as_deref(), wb.site.as_deref()), (Some(A), Some(B)));
        assert_eq!(wa.criteria, vec![crit("x", true)]);
        assert_eq!(wb.criteria, vec![crit("x", false)]);
        assert_eq!(wa.session_ids, ["sa"]);
        assert_eq!(wb.session_ids, ["sb"]);
        assert_eq!(wa.last_writes[0].kind, JiraWriteKind::MirrorTransition);
        assert_eq!(wb.last_writes[0].kind, JiraWriteKind::Worklog);
        assert_eq!((wa.last_writes.len(), wb.last_writes.len()), (1, 1));
        assert_eq!(back.id_for_key(dir.path(), B, "web-12").unwrap(), "10086");
        assert_eq!(
            back.id_for_key(dir.path(), "c.atlassian.net", "WEB-12"),
            None
        );

        // And removing the last session of one leaves the other's record.
        assert!(back.session_removed(dir.path(), &a, "sa").is_none());
        assert!(back.get(dir.path(), &b).is_some());
        // Without its site, the id alone names neither.
        let bare = TicketIdentity::new(None, "10086");
        assert!(back.get(dir.path(), &bare).is_none());
    }

    /// jira-multi-account FR-18: today's file, byte for byte, through the store.
    #[test]
    fn a_file_of_the_version_before_keeps_its_checks() {
        let dir = tmp();
        std::fs::create_dir_all(dir.path()).unwrap();
        let file = dir.path().join(WORK_FILE);
        let record = |id: &str, key: &str, session: &str| {
            json!({
                "ticketId": id, "key": key, "sessionIds": [session],
                "criteria": [{ "text": "a", "checked": true }, { "text": "b", "checked": false }],
                "activeMs": 0, "pr": null, "lastWrites": []
            })
        };
        let today = json!({
            "10086": record("10086", "ORB-1", "s1"),
            "7": record("7", "ORB-7", "gone"),
        });
        std::fs::write(&file, today.to_string()).unwrap();
        let store = WorkStore::default();
        let sessions = [SessionTicket {
            session_id: "s1".into(),
            ticket: t("10086"),
            key: "ORB-1".into(),
        }];
        store.migrate(dir.path(), &sessions, None).unwrap();
        let back = WorkStore::default();
        let w = back.get(dir.path(), &t("10086")).unwrap();
        assert_eq!(w.criteria, vec![crit("a", true), crit("b", false)]);
        assert_eq!(w.site.as_deref(), Some(A));

        // Nobody says whose `7` is: still in the file after other saves, and found later.
        back.set_criterion(dir.path(), &t("10086"), 1, true)
            .unwrap();
        let raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(raw["7"], today["7"]);
        let next = WorkStore::default();
        next.migrate(dir.path(), &[], Some(B)).unwrap();
        let seven = TicketIdentity::new(Some(B), "7");
        let w = next.get(dir.path(), &seven).unwrap();
        assert_eq!(w.criteria[0], crit("a", true));
    }

    #[test]
    fn a_migration_never_touches_an_unreadable_file() {
        let dir = tmp();
        std::fs::create_dir_all(dir.path()).unwrap();
        let file = dir.path().join(WORK_FILE);
        std::fs::write(&file, b"not json").unwrap();
        WorkStore::default()
            .migrate(dir.path(), &[], Some(A))
            .unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"not json");
    }
}
