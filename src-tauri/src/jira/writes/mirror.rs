//! jira-cohorte-bridge JI-10 (FRAN-37): the mirror's two writes — a transition that never moves
//! backward or guesses (FR-14), and a comment never posted twice (FR-15). A child of `writes` so
//! it shares the result helpers; its tests are in `jira/mirror_tests.rs` with the mirror's.

use super::{done, failed, same, skipped};
use crate::jira::client::JiraClient;
use crate::jira::{JiraWriteKind, JiraWriteResult, WriteReason};

/// How many of the newest comments the mirror reads before posting (the duplicate check).
pub const MIRROR_COMMENT_LOOKBACK: u32 = 100;

/// FR-14 for the mirror. `current` is the status the caller just read from the issue; `ahead`
/// says it already maps to a later stage group than `target`'s (decided by `mirror.rs` from the
/// saved table). Same status ⇒ `already`; ahead ⇒ `backward` (never moved back); no transition
/// reaching `target` ⇒ `notInWorkflow` (never guessed); else the matched transition's id.
pub fn mirror_transition(
    client: &dyn JiraClient,
    issue_id: &str,
    current: &str,
    target: &str,
    ahead: bool,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::MirrorTransition;
    if same(current, target) {
        return skipped(kind, WriteReason::Already, now);
    }
    if ahead {
        return skipped(kind, WriteReason::Backward, now);
    }
    let transition_id = match client.transitions(issue_id) {
        Ok(offered) => match offered.iter().find(|t| same(&t.to.name, target)) {
            Some(t) => t.id.clone(),
            None => return skipped(kind, WriteReason::NotInWorkflow, now),
        },
        Err(e) => return failed(kind, e, now),
    };
    match client.transition(issue_id, &transition_id) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}

/// A comment's text without its whitespace — what the duplicate check compares, so ADF's
/// paragraphs and hard breaks read back equal to the `\n`s that were posted.
fn folded(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// FR-15 for the mirror: post `body` unless an identical comment is already on the issue
/// (`skipped / already`) — the check before the write that keeps two windows or two machines
/// mirroring the same ticket from commenting twice. A comments list that cannot be read fails
/// the write rather than risking the duplicate.
pub fn mirror_comment(
    client: &dyn JiraClient,
    issue_id: &str,
    body: &str,
    now: i64,
) -> JiraWriteResult {
    let kind = JiraWriteKind::MirrorComment;
    let want = folded(body);
    match client.comments(issue_id, MIRROR_COMMENT_LOOKBACK) {
        Ok(existing) => {
            if existing
                .iter()
                .any(|c| folded(&super::super::adf::to_text(&c.body)) == want)
            {
                return skipped(kind, WriteReason::Already, now);
            }
        }
        Err(e) => return failed(kind, e, now),
    }
    match client.add_comment(issue_id, body) {
        Ok(()) => done(kind, now),
        Err(e) => failed(kind, e, now),
    }
}
