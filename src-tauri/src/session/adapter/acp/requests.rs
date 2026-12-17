//! The agent's open asks — permission requests and questions — keyed by the
//! card's block id, and the exact replies each decision writes back.
//!
//! An ACP permission request offers options the client picks **by `kind`**
//! (`allow_once` / `allow_always` / `reject_once` / `reject_always`), never by
//! `optionId`, which is the agent's own label (`allow-edits-session`). The
//! cards offer `allowOnce` / `denyOnce` only: a remembered rule is Claude
//! Code's (`permissions_decide` refuses `remember` for any other runtime), and
//! an `allow_always` would hand the agent a grant Francois never shows again.
use super::protocol::RequestId;
use super::Extensions;
use crate::permissions::PermissionAsk;
use crate::session::application::{ControlAck, PermissionDecision};
use crate::session::SessionQuestion;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const INPUT_JSON_LIMIT: usize = 4000;

#[derive(Clone, Debug)]
struct Choice {
    id: String,
    kind: String,
}

enum Ask {
    Permission(Vec<Choice>),
    Question(Vec<SessionQuestion>),
}

struct Entry {
    block_id: String,
    rpc: RequestId,
    ask: Ask,
}

/// A reply to write: the agent's request id and the `result` it carries.
pub(crate) type Reply = (RequestId, Value);

#[derive(Default)]
pub(crate) struct Ledger {
    entries: Vec<Entry>,
}

fn choices(params: &Value) -> Vec<Choice> {
    params
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|option| {
            Some(Choice {
                id: option.get("optionId")?.as_str()?.to_string(),
                kind: option.get("kind")?.as_str()?.to_string(),
            })
        })
        .collect()
}

fn selected(choice: &Choice) -> Value {
    json!({"outcome": {"outcome": "selected", "optionId": choice.id}})
}

fn cancelled() -> Value {
    json!({"outcome": {"outcome": "cancelled"}})
}

fn pick<'a>(choices: &'a [Choice], kind: &str) -> Option<&'a Choice> {
    choices.iter().find(|choice| choice.kind == kind)
}

/// The tool a permission request is about, as one pretty JSON string bounded
/// like Claude's cards.
fn input_json(tool_call: &Value) -> String {
    let input = tool_call.get("rawInput").cloned().unwrap_or(Value::Null);
    let mut text = serde_json::to_string_pretty(&input).unwrap_or_default();
    if text.len() > INPUT_JSON_LIMIT {
        text.truncate(text.floor_char_boundary(INPUT_JSON_LIMIT));
    }
    text
}

/// The permission mode answers some requests itself, without a card:
/// `acceptEdits`/`auto` allow file edits, `bypassPermissions` allows all
/// (the agent also runs with its own always-approve flag, so this is a
/// belt-and-braces path). Never `plan`, never `default`.
pub(crate) fn auto_reply(permission_mode: &str, params: &Value) -> Option<Value> {
    let kind = params
        .pointer("/toolCall/kind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let allowed = match permission_mode {
        "bypassPermissions" => true,
        "acceptEdits" | "auto" => matches!(kind, "edit" | "delete" | "move"),
        _ => false,
    };
    if !allowed {
        return None;
    }
    pick(&choices(params), "allow_once").map(selected)
}

impl Ledger {
    /// Park a `session/request_permission`. `None` when it offers nothing the
    /// card can answer (no `allow_once` and no `reject_once`): the caller
    /// replies `cancelled` at once rather than leave the agent hanging.
    pub(crate) fn permission(
        &mut self,
        block_id: String,
        rpc: RequestId,
        params: &Value,
        tool_name: String,
        cwd: &str,
    ) -> Option<PermissionAsk> {
        let options = choices(params);
        let mut decisions = Vec::new();
        if pick(&options, "allow_once").is_some() {
            decisions.push("allowOnce".to_string());
        }
        if pick(&options, "reject_once").is_some() {
            decisions.push("denyOnce".to_string());
        }
        if decisions.is_empty() {
            return None;
        }
        let tool_call = params.get("toolCall").unwrap_or(&Value::Null);
        let ask = PermissionAsk {
            allowed_decisions: Some(decisions),
            tool_name,
            summary: tool_call
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            input_json: input_json(tool_call),
            cwd: cwd.into(),
            pattern: String::new(),
            pattern_label: String::new(),
            decision_reason: None,
            decision_reason_type: None,
            decision_reason_hook_event: None,
        };
        self.entries.push(Entry {
            block_id,
            rpc,
            ask: Ask::Permission(options),
        });
        Some(ask)
    }

    pub(crate) fn question(
        &mut self,
        block_id: String,
        rpc: RequestId,
        questions: Vec<SessionQuestion>,
    ) {
        self.entries.push(Entry {
            block_id,
            rpc,
            ask: Ask::Question(questions),
        });
    }

    fn position(&self, block_id: &str, question: bool) -> Option<usize> {
        self.entries.iter().position(|entry| {
            entry.block_id == block_id && matches!(entry.ask, Ask::Question(_)) == question
        })
    }

    pub(crate) fn claim_permission(
        &mut self,
        block_id: &str,
        decision: PermissionDecision,
    ) -> Result<Reply, ControlAck> {
        let index = self
            .position(block_id, false)
            .ok_or(ControlAck::NotPending)?;
        let Ask::Permission(options) = &self.entries[index].ask else {
            return Err(ControlAck::NotPending);
        };
        let kind = match decision {
            PermissionDecision::Allow => "allow_once",
            PermissionDecision::Deny => "reject_once",
            PermissionDecision::Cancel => return Err(ControlAck::Unsupported),
        };
        let reply = pick(options, kind)
            .map(selected)
            .ok_or(ControlAck::Unsupported)?;
        let entry = self.entries.remove(index);
        Ok((entry.rpc, reply))
    }

    pub(crate) fn claim_answer(
        &mut self,
        block_id: &str,
        answers: &Value,
        extensions: &Extensions,
    ) -> Result<Reply, ControlAck> {
        let index = self
            .position(block_id, true)
            .ok_or(ControlAck::NotPending)?;
        let Ask::Question(questions) = &self.entries[index].ask else {
            return Err(ControlAck::NotPending);
        };
        let answers: BTreeMap<String, String> =
            serde_json::from_value(answers.clone()).map_err(|_| ControlAck::InvalidAnswer)?;
        if answers.is_empty()
            || answers
                .keys()
                .any(|key| !questions.iter().any(|q| &q.question == key))
        {
            return Err(ControlAck::InvalidAnswer);
        }
        let reply = (extensions.answer)(&answers, questions);
        let entry = self.entries.remove(index);
        Ok((entry.rpc, reply))
    }

    pub(crate) fn counts(&self) -> (usize, usize) {
        let questions = self
            .entries
            .iter()
            .filter(|entry| matches!(entry.ask, Ask::Question(_)))
            .count();
        (questions, self.entries.len() - questions)
    }

    /// Abandon every open ask: `(question block ids, permission block ids,
    /// the cancel replies to write)`.
    pub(crate) fn drain(
        &mut self,
        extensions: &Extensions,
    ) -> (Vec<String>, Vec<String>, Vec<Reply>) {
        let mut questions = Vec::new();
        let mut permissions = Vec::new();
        let mut replies = Vec::new();
        for entry in self.entries.drain(..) {
            match entry.ask {
                Ask::Question(_) => {
                    questions.push(entry.block_id);
                    replies.push((entry.rpc, (extensions.cancel_question)()));
                }
                Ask::Permission(_) => {
                    permissions.push(entry.block_id);
                    replies.push((entry.rpc, cancelled()));
                }
            }
        }
        (questions, permissions, replies)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `session/request_permission` exactly as the spike's t1 captured it.
    fn request() -> Value {
        json!({"sessionId":"s","toolCall":{"toolCallId":"c1","kind":"edit","title":"Edit `notes.txt`",
            "rawInput":{"variant":"SearchReplace","file_path":"notes.txt","old_string":"beta","new_string":"BETA"}},
            "options":[{"optionId":"allow-edits-session","name":"Yes, allow edits for this session","kind":"allow_always"},
                       {"optionId":"allow-once","name":"Yes","kind":"allow_once"},
                       {"optionId":"reject-once","name":"No","kind":"reject_once"}]})
    }

    #[test]
    fn a_permission_offers_allow_once_and_deny_once_and_picks_by_kind() {
        let mut ledger = Ledger::default();
        let ask = ledger
            .permission(
                "p1".into(),
                RequestId::Integer(2),
                &request(),
                "Edit".into(),
                "/repo",
            )
            .unwrap();
        assert_eq!(
            ask.allowed_decisions,
            Some(vec!["allowOnce".into(), "denyOnce".into()])
        );
        assert_eq!(ask.tool_name, "Edit");
        assert_eq!(ask.summary, "Edit `notes.txt`");
        assert!(ask.input_json.contains("SearchReplace"));
        assert_eq!(ledger.counts(), (0, 1));
        let (rpc, reply) = ledger
            .claim_permission("p1", PermissionDecision::Allow)
            .unwrap();
        assert_eq!(rpc, RequestId::Integer(2));
        // Never the `allow_always` option the spike's probe happened to pick.
        assert_eq!(
            reply,
            json!({"outcome":{"outcome":"selected","optionId":"allow-once"}})
        );
        assert_eq!(
            ledger.claim_permission("p1", PermissionDecision::Allow),
            Err(ControlAck::NotPending)
        );
    }

    #[test]
    fn deny_is_reject_once_and_cancel_is_not_offered() {
        let mut ledger = Ledger::default();
        ledger.permission(
            "p1".into(),
            RequestId::Integer(0),
            &request(),
            "Edit".into(),
            "/",
        );
        assert_eq!(
            ledger.claim_permission("p1", PermissionDecision::Cancel),
            Err(ControlAck::Unsupported)
        );
        let (_, reply) = ledger
            .claim_permission("p1", PermissionDecision::Deny)
            .unwrap();
        assert_eq!(
            reply,
            json!({"outcome":{"outcome":"selected","optionId":"reject-once"}})
        );
    }

    #[test]
    fn a_request_with_nothing_answerable_parks_nothing() {
        let mut ledger = Ledger::default();
        let only_always = json!({"toolCall":{},"options":[{"optionId":"a","kind":"allow_always"}]});
        assert!(ledger
            .permission(
                "p".into(),
                RequestId::Integer(0),
                &only_always,
                "T".into(),
                "/"
            )
            .is_none());
        assert_eq!(ledger.counts(), (0, 0));
    }

    #[test]
    fn the_permission_mode_answers_edits_in_accept_edits_and_everything_in_bypass() {
        assert_eq!(
            auto_reply("acceptEdits", &request()),
            Some(json!({"outcome":{"outcome":"selected","optionId":"allow-once"}}))
        );
        assert!(auto_reply("auto", &request()).is_some());
        assert!(auto_reply("bypassPermissions", &request()).is_some());
        assert!(auto_reply("default", &request()).is_none());
        assert!(auto_reply("plan", &request()).is_none());
        let mut shell = request();
        shell["toolCall"]["kind"] = json!("execute");
        assert!(auto_reply("acceptEdits", &shell).is_none());
    }

    fn questions() -> Vec<SessionQuestion> {
        (super::super::xai::EXTENSIONS.parse_questions)(&json!({"questions":[
            {"question":"Q?","options":[{"label":"A","description":""},{"label":"B","description":""}],"multiSelect":null}]}))
        .unwrap()
    }

    #[test]
    fn an_answer_must_name_the_parked_questions() {
        let ext = &super::super::xai::EXTENSIONS;
        let mut ledger = Ledger::default();
        ledger.question("q1".into(), RequestId::Integer(0), questions());
        assert_eq!(
            ledger.claim_answer("q1", &json!({"Other?": "A"}), ext),
            Err(ControlAck::InvalidAnswer)
        );
        assert_eq!(
            ledger.claim_answer("q1", &json!({}), ext),
            Err(ControlAck::InvalidAnswer)
        );
        assert_eq!(
            ledger.claim_answer("q1", &json!([1]), ext),
            Err(ControlAck::InvalidAnswer)
        );
        let (rpc, reply) = ledger.claim_answer("q1", &json!({"Q?": "B"}), ext).unwrap();
        assert_eq!(rpc, RequestId::Integer(0));
        assert_eq!(reply, json!({"outcome":"accepted","answers":{"Q?":"B"}}));
        assert_eq!(
            ledger.claim_answer("q1", &json!({"Q?": "B"}), ext),
            Err(ControlAck::NotPending)
        );
    }

    #[test]
    fn a_question_id_never_claims_a_permission_and_draining_cancels_both() {
        let ext = &super::super::xai::EXTENSIONS;
        let mut ledger = Ledger::default();
        ledger.question("x".into(), RequestId::Integer(0), questions());
        ledger.permission(
            "y".into(),
            RequestId::Integer(1),
            &request(),
            "Edit".into(),
            "/",
        );
        assert_eq!(
            ledger.claim_permission("x", PermissionDecision::Allow),
            Err(ControlAck::NotPending)
        );
        assert_eq!(ledger.counts(), (1, 1));
        let (questions, permissions, replies) = ledger.drain(ext);
        assert_eq!(
            (questions, permissions),
            (vec!["x".to_string()], vec!["y".to_string()])
        );
        assert_eq!(
            replies,
            vec![
                (RequestId::Integer(0), json!({"outcome":"cancelled"})),
                (
                    RequestId::Integer(1),
                    json!({"outcome":{"outcome":"cancelled"}})
                ),
            ]
        );
        assert_eq!(ledger.counts(), (0, 0));
    }
}
