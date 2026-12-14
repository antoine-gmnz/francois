//! jira-tickets FR-27 (JI-7, FRAN-34): the session side of **Ask for evidence**.
//!
//! `jira_request_report` sends the core-authored report turn and parks a request keyed by
//! session, tied to that turn's user block id. When the session's turn settles (`on_progress`,
//! called from the one progress seam every turn end already goes through), the request is taken
//! and the turn's final assistant message — the last assistant block AFTER the request's own user
//! block — is handed to `jira::report_arrived`, which parses it and records proposals. A request
//! is taken exactly once: by the first settle after its turn began. `jira` never names `session`.

use super::{status, BlockKind, BufBlock, Engine};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PendingReport {
    pub ticket: crate::jira::TicketIdentity,
    /// The block id the report turn's user message was sent with.
    pub block_id: String,
    /// FR-37: the turn also asked for the hand-back draft.
    pub hand_back: bool,
}

fn pending() -> std::sync::MutexGuard<'static, HashMap<String, PendingReport>> {
    static PENDING: OnceLock<Mutex<HashMap<String, PendingReport>>> = OnceLock::new();
    PENDING
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|p| p.into_inner())
}

pub(crate) fn park(session_id: &str, request: PendingReport) {
    pending().insert(session_id.to_string(), request);
}

pub(crate) fn drop_request(session_id: &str) {
    pending().remove(session_id);
}

/// What a settle decides for a parked request. Pure over the session's state.
#[derive(Debug, PartialEq)]
pub(crate) enum Settle {
    /// Still running, or its turn has not begun (its user block is not buffered yet): keep it.
    Wait,
    /// The turn is over: the final assistant text after the request's block, if any.
    Done(Option<String>),
}

pub(crate) fn decide(status: &str, blocks: &[BufBlock], block_id: &str) -> Settle {
    if status::is_busy(status) {
        return Settle::Wait;
    }
    let Some(start) = blocks.iter().position(|b| b.block_id == block_id) else {
        return Settle::Wait;
    };
    // The turn ends at the next user block: a queued prompt popped without a settle is a later
    // turn, and its reply is never this request's.
    let rest = &blocks[start + 1..];
    let end = rest
        .iter()
        .position(|b| b.kind == BlockKind::User)
        .unwrap_or(rest.len());
    let text = rest[..end]
        .iter()
        .rev()
        .find(|b| b.kind == BlockKind::Assistant)
        .map(|b| b.text.clone());
    Settle::Done(text)
}

/// Called on every turn-progress notification; cheap when nothing is parked.
pub(crate) fn on_progress(app: &AppHandle, session_id: &str) {
    let Some(request) = pending().get(session_id).cloned() else {
        return;
    };
    let engine = app.state::<Engine>();
    let settle = engine
        .with_session(session_id, |s| {
            decide(&s.status, &s.block_buffer, &request.block_id)
        })
        .unwrap_or(Settle::Done(None));
    let Settle::Done(text) = settle else {
        return;
    };
    // Taken once: only the caller that still finds this exact request removes and handles it.
    {
        let mut map = pending();
        if map.get(session_id) != Some(&request) {
            return;
        }
        map.remove(session_id);
    }
    crate::jira::report_arrived(
        app,
        &request.ticket,
        session_id,
        text.as_deref(),
        request.hand_back,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, kind: BlockKind, text: &str) -> BufBlock {
        let mut b = BufBlock::new(id, kind);
        b.text = text.into();
        b
    }

    #[test]
    fn waits_while_busy_or_before_the_turn_began() {
        let blocks = vec![block("u", BlockKind::User, "ask")];
        assert_eq!(decide(status::RUNNING, &blocks, "u"), Settle::Wait);
        assert_eq!(
            decide(status::AWAITING_APPROVAL, &blocks, "u"),
            Settle::Wait
        );
        assert_eq!(decide(status::IDLE, &blocks, "other"), Settle::Wait);
    }

    #[test]
    fn reads_the_last_assistant_block_after_its_own_prompt() {
        let blocks = vec![
            block("a0", BlockKind::Assistant, "earlier reply"),
            block("u", BlockKind::User, "report please"),
            block("a1", BlockKind::Assistant, "thinking aloud"),
            block("t", BlockKind::Tool, ""),
            block("a2", BlockKind::Assistant, "final ```francois-criteria"),
        ];
        assert_eq!(
            decide(status::IDLE, &blocks, "u"),
            Settle::Done(Some("final ```francois-criteria".into()))
        );
        assert_eq!(
            decide(status::ERROR, &blocks[..2], "u"),
            Settle::Done(None),
            "an earlier reply is never taken for this turn's"
        );
    }

    #[test]
    fn a_queued_turn_after_the_report_is_never_read_as_its_reply() {
        // A prompt queued while the report turn ran is popped without a settle; the request is
        // then read after THAT turn — its reply must not stand in for the report's.
        let blocks = vec![
            block("u", BlockKind::User, "report please"),
            block("a1", BlockKind::Assistant, "the report"),
            block("u2", BlockKind::User, "queued follow-up"),
            block("a2", BlockKind::Assistant, "an unrelated reply"),
        ];
        assert_eq!(
            decide(status::IDLE, &blocks, "u"),
            Settle::Done(Some("the report".into()))
        );
        let no_reply = vec![
            block("u", BlockKind::User, "report please"),
            block("u2", BlockKind::User, "queued follow-up"),
            block("a2", BlockKind::Assistant, "an unrelated reply"),
        ];
        assert_eq!(decide(status::IDLE, &no_reply, "u"), Settle::Done(None));
    }

    #[test]
    fn a_request_is_parked_and_dropped_by_session() {
        park(
            "s-report-test",
            PendingReport {
                ticket: crate::jira::TicketIdentity::new(None, "1"),
                block_id: "b".into(),
                hand_back: false,
            },
        );
        assert!(pending().contains_key("s-report-test"));
        drop_request("s-report-test");
        assert!(!pending().contains_key("s-report-test"));
    }
}
