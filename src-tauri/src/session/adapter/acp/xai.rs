//! xAI's `_x.ai/*` extensions to ACP, as `grok agent stdio` 1.0.106 speaks
//! them — the `Extensions` table Grok's profile points at.
//!
//! - **Questions** (FRAN-16, `specs/research/acp-transport.md` §7): the
//!   agent→client request `_x.ai/ask_user_question {toolCallId, questions,
//!   mode}` is answered `{"outcome":"accepted","answers":{<question>: label |
//!   free text | [labels]}}` or `{"outcome":"cancelled"}`. Proven by two real
//!   prompts (fixture `grok-ask-user-question.ndjson`).
//! - **The question's own tool card**: the same ask arrives as a `tool_call`
//!   whose `_meta["x.ai/tool"].kind` is `ask_user`; the question card already
//!   renders it, so the tool card is hidden.
//! - **Usage**: no ACP `usage_update`; the `session/prompt` result's `_meta`
//!   carries the last model call's size at top level and the turn's totals
//!   under `usage` (spike §4 row 7).
//!
//! Everything else `_x.ai/*` (announcements, settings, queue, session setup,
//! `session_notification`…) is notification noise the runtime ignores.
use super::{Extensions, TurnUsage};
use crate::session::SessionQuestion;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub(crate) const QUESTION_METHOD: &str = "_x.ai/ask_user_question";

fn tool_meta(update: &Value) -> Option<&Value> {
    update.get("_meta")?.get("x.ai/tool")
}

fn parse_questions(params: &Value) -> Option<Vec<SessionQuestion>> {
    let questions: Vec<Value> = params
        .get("questions")?
        .as_array()?
        .iter()
        .map(|question| {
            let mut question = question.clone();
            // Grok sends `"multiSelect": null` for a single choice.
            if let Some(object) = question.as_object_mut() {
                if object.get("multiSelect").is_some_and(Value::is_null) {
                    object.remove("multiSelect");
                }
            }
            question
        })
        .collect();
    crate::session::parse_questions(&json!({ "questions": questions }))
}

/// A multi-select answer arrives joined by `", "`. When every piece is one of
/// the question's labels it goes back as a list (Grok then records each as
/// `picked`); otherwise — free text, or a label that itself holds a comma —
/// the string goes as typed, which Grok also accepts.
fn answer(answers: &BTreeMap<String, String>, questions: &[SessionQuestion]) -> Value {
    let mut out = Map::new();
    for (question_text, value) in answers {
        let question = questions.iter().find(|q| &q.question == question_text);
        let labels: Option<Vec<&str>> = question.filter(|q| q.multi_select).and_then(|q| {
            let parts: Vec<&str> = value.split(", ").collect();
            parts
                .iter()
                .all(|part| q.options.iter().any(|o| o.label == *part))
                .then_some(parts)
        });
        out.insert(
            question_text.clone(),
            match labels {
                Some(labels) => json!(labels),
                None => json!(value),
            },
        );
    }
    json!({ "outcome": "accepted", "answers": out })
}

fn cancel_question() -> Value {
    json!({ "outcome": "cancelled" })
}

fn hides_tool(update: &Value) -> bool {
    tool_meta(update)
        .and_then(|meta| meta.get("kind"))
        .and_then(Value::as_str)
        == Some("ask_user")
}

fn tool_name(update: &Value) -> Option<String> {
    tool_meta(update)?
        .get("name")?
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn usage(result: &Value) -> Option<TurnUsage> {
    let meta = result.get("_meta")?;
    let number = |value: &Value, key: &str| value.get(key).and_then(Value::as_u64);
    let totals = meta.get("usage").unwrap_or(&Value::Null);
    Some(TurnUsage {
        context_used: number(meta, "totalTokens"),
        input_tokens: number(totals, "inputTokens"),
        output_tokens: number(totals, "outputTokens"),
    })
}

pub(crate) const EXTENSIONS: Extensions = Extensions {
    question_method: Some(QUESTION_METHOD),
    parse_questions,
    answer,
    cancel_question,
    hides_tool,
    tool_name,
    usage,
};

#[cfg(test)]
mod tests {
    use super::*;

    /// The request exactly as `q2` captured it.
    fn request() -> Value {
        json!({"sessionId":"s","toolCallId":"call-1","mode":"default","questions":[
            {"question":"Which colour?","options":[{"label":"Red","description":"Red"},{"label":"Blue (Recommended)","description":"Blue"}],"multiSelect":null},
            {"question":"Which pets?","options":[{"label":"Cats","description":"Cats"},{"label":"Dogs","description":"Dogs"},{"label":"Fish","description":"Fish"}],"multiSelect":true}]})
    }

    #[test]
    fn questions_parse_with_a_null_multi_select_and_keep_the_recommendation() {
        let questions = parse_questions(&request()).expect("parsed");
        assert_eq!(questions.len(), 2);
        assert_eq!(questions[0].question, "Which colour?");
        assert!(!questions[0].multi_select);
        assert!(questions[0].options[1].recommended);
        assert_eq!(questions[0].options[1].label, "Blue (Recommended)");
        assert!(questions[1].multi_select);
        assert_eq!(questions[0].header, "");
        assert!(parse_questions(&json!({"questions": []})).is_none());
    }

    #[test]
    fn answers_are_keyed_by_question_and_multi_select_labels_become_a_list() {
        let questions = parse_questions(&request()).unwrap();
        let answers = BTreeMap::from([
            ("Which colour?".to_string(), "Red".to_string()),
            ("Which pets?".to_string(), "Cats, Dogs".to_string()),
        ]);
        // q2 call 1: accepted, `picked: ["Cats","Dogs"]`.
        assert_eq!(
            answer(&answers, &questions),
            json!({"outcome":"accepted","answers":{"Which colour?":"Red","Which pets?":["Cats","Dogs"]}})
        );
    }

    #[test]
    fn free_text_goes_as_typed() {
        let questions = parse_questions(&request()).unwrap();
        let answers = BTreeMap::from([
            (
                "Which colour?".to_string(),
                "A colour of my own".to_string(),
            ),
            ("Which pets?".to_string(), "Cats, a parrot".to_string()),
        ]);
        // q2 call 2: accepted as strings.
        assert_eq!(
            answer(&answers, &questions),
            json!({"outcome":"accepted","answers":{"Which colour?":"A colour of my own","Which pets?":"Cats, a parrot"}})
        );
    }

    #[test]
    fn cancel_is_the_declined_outcome() {
        assert_eq!(cancel_question(), json!({"outcome":"cancelled"}));
    }

    #[test]
    fn the_question_tool_card_is_hidden_and_tool_names_come_from_meta() {
        let ask = json!({"sessionUpdate":"tool_call","toolCallId":"q","title":"ask_user_question","_meta":{"x.ai/tool":{"name":"ask_user_question","kind":"ask_user"}}});
        assert!(hides_tool(&ask));
        let read = json!({"sessionUpdate":"tool_call","toolCallId":"r","title":"read_file","_meta":{"x.ai/tool":{"name":"read_file","kind":"read"}}});
        assert!(!hides_tool(&read));
        assert_eq!(tool_name(&read).as_deref(), Some("read_file"));
        assert_eq!(tool_name(&json!({})), None);
    }

    #[test]
    fn usage_reads_the_last_call_size_and_the_turn_totals() {
        // spike §4 row 7, verbatim figures.
        let result = json!({"stopReason":"end_turn","_meta":{"totalTokens":15370,"modelId":"grok-4.7","inputTokens":15331,"outputTokens":32,
            "usage":{"inputTokens":43651,"outputTokens":174,"totalTokens":43825}}});
        assert_eq!(
            usage(&result),
            Some(TurnUsage {
                context_used: Some(15370),
                input_tokens: Some(43651),
                output_tokens: Some(174)
            })
        );
        // A cancelled turn states only its size.
        let cancelled = json!({"stopReason":"cancelled","_meta":{"totalTokens":1823}});
        assert_eq!(
            usage(&cancelled),
            Some(TurnUsage {
                context_used: Some(1823),
                ..TurnUsage::default()
            })
        );
        assert_eq!(usage(&json!({"stopReason":"end_turn"})), None);
    }
}
