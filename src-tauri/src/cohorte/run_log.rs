//! cohorte-native-v4 FR-34 (agent output): one agent run's record as Cohorte
//! keeps it — `<CLAUDE_CONFIG_DIR>/cohorte-ui/runs/<projectId>/<runId>.json` —
//! read into the contract's `CohorteRun`.
//!
//! The CLI has no verb that prints a run, and `autopilot --status` does not
//! carry the agent's words: a lead that asks an `AskUserQuestion` leaves the
//! question ONLY in this record. So the record is read directly, tolerantly
//! (its shape is not pinned): unknown entry kinds are skipped, a missing file is
//! `None`, and ids are checked before they become a path.

use crate::ipc::{AppError, ErrorCode};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The last entries kept — a long build run has thousands of tool events.
pub const ENTRIES_KEEP: usize = 200;
/// One entry's text is cut past this many characters.
pub const TEXT_MAX: usize = 8_000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub question: String,
    pub header: Option<String>,
    pub multi_select: bool,
    pub options: Vec<QuestionOption>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Entry {
    Text {
        at: u64,
        text: String,
    },
    Question {
        at: u64,
        questions: Vec<Question>,
    },
    Reply {
        at: u64,
        text: String,
    },
    Tool {
        at: u64,
        name: String,
        summary: Option<String>,
    },
    /// A tool call that needed the developer's permission.
    Approval {
        at: u64,
        tool: String,
        summary: Option<String>,
        /// `allow` / `deny`; `None` = nobody answered it
        decision: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Result {
        at: u64,
        ok: bool,
        cost_usd: Option<f64>,
    },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub command: String,
    pub model: Option<String>,
    pub status: String,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    /// entries cut from the front to keep `ENTRIES_KEEP`
    pub dropped: usize,
    pub entries: Vec<Entry>,
}

/// An id that may become one path segment: Cohorte's are short hex strings.
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn run_path(config_dir: &Path, project_id: &str, run_id: &str) -> Option<PathBuf> {
    (safe_id(project_id) && safe_id(run_id)).then(|| {
        config_dir
            .join("cohorte-ui")
            .join("runs")
            .join(project_id)
            .join(format!("{run_id}.json"))
    })
}

fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn clip(text: String) -> String {
    if text.chars().count() <= TEXT_MAX {
        return text;
    }
    let mut cut: String = text.chars().take(TEXT_MAX).collect();
    cut.push('…');
    cut
}

fn parse_question(q: &Value) -> Option<Question> {
    let question = s(q, "question").filter(|x| !x.is_empty())?;
    Some(Question {
        question: clip(question),
        header: s(q, "header"),
        multi_select: q
            .get("multiSelect")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        options: q
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|o| {
                Some(QuestionOption {
                    label: s(o, "label").filter(|l| !l.is_empty())?,
                    description: s(o, "description"),
                })
            })
            .collect(),
    })
}

/// `requestId` → decision, from the `resolved` events that answer the asks.
fn decisions(events: &[Value]) -> HashMap<&str, &str> {
    events
        .iter()
        .filter(|e| e.get("kind").and_then(Value::as_str) == Some("resolved"))
        .filter_map(|e| Some((e.get("requestId")?.as_str()?, e.get("decision")?.as_str()?)))
        .collect()
}

fn parse_entry(e: &Value, decided: &HashMap<&str, &str>) -> Option<Entry> {
    let at = e.get("t").and_then(Value::as_u64).unwrap_or(0);
    match e.get("kind").and_then(Value::as_str)? {
        "text" => Some(Entry::Text {
            at,
            text: clip(s(e, "text").filter(|t| !t.trim().is_empty())?),
        }),
        "reply" => Some(Entry::Reply {
            at,
            text: clip(s(e, "text")?),
        }),
        "question" => {
            let questions: Vec<Question> = e
                .get("questions")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(parse_question)
                .collect();
            (!questions.is_empty()).then_some(Entry::Question { at, questions })
        }
        "tool" => Some(Entry::Tool {
            at,
            name: s(e, "name").unwrap_or_else(|| "tool".into()),
            summary: s(e, "summary").map(clip),
        }),
        "approval" => Some(Entry::Approval {
            at,
            tool: s(e, "tool").unwrap_or_else(|| "a tool".into()),
            summary: s(e, "summary").filter(|x| !x.is_empty()).map(clip),
            decision: e
                .get("requestId")
                .and_then(Value::as_str)
                .and_then(|id| decided.get(id))
                .map(|d| (*d).to_string()),
        }),
        "result" => Some(Entry::Result {
            at,
            ok: e.get("ok").and_then(Value::as_bool).unwrap_or(false),
            cost_usd: e.get("costUsd").and_then(Value::as_f64),
        }),
        // tool_result and anything newer: not shown
        _ => None,
    }
}

pub fn parse_run(text: &str) -> Result<Run, AppError> {
    let v: Value = serde_json::from_str(text).map_err(|_| {
        AppError::new(
            ErrorCode::CohorteOutputInvalid,
            "Cohorte's run record is not valid JSON.",
        )
    })?;
    let events = v
        .get("events")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let decided = decisions(events);
    let mut entries: Vec<Entry> = events
        .iter()
        .filter_map(|e| parse_entry(e, &decided))
        .collect();
    let dropped = entries.len().saturating_sub(ENTRIES_KEEP);
    entries.drain(..dropped);
    Ok(Run {
        id: s(&v, "id").unwrap_or_default(),
        command: s(&v, "command").unwrap_or_default(),
        model: s(&v, "model"),
        status: s(&v, "status").unwrap_or_default(),
        started_at: s(&v, "startedAt"),
        ended_at: s(&v, "endedAt"),
        dropped,
        entries,
    })
}

/// The run record, `None` when there is none (not written yet, or the ids are unsafe).
pub fn read_run(
    config_dir: &Path,
    project_id: &str,
    run_id: &str,
) -> Result<Option<Run>, AppError> {
    let Some(path) = run_path(config_dir, project_id, run_id) else {
        return Ok(None);
    };
    match std::fs::read_to_string(&path) {
        Ok(text) => parse_run(&text).map(Some),
        Err(_) => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEAD_RUN: &str = include_str!("fixtures/v1.0.1/run-lead-question.synthetic.json");

    #[test]
    fn a_lead_run_keeps_its_words_its_question_and_the_reply() {
        let r = parse_run(LEAD_RUN).unwrap();
        assert_eq!(r.command, "/cohorte-plan fix-cohorte-menu");
        assert_eq!(r.model.as_deref(), Some("opus"));
        let q = r
            .entries
            .iter()
            .find_map(|e| match e {
                Entry::Question { questions, .. } => Some(questions),
                _ => None,
            })
            .unwrap();
        assert_eq!(q.len(), 3);
        assert!(q[0].question.contains("cohorte menu"));
        assert_eq!(q[0].header.as_deref(), Some("Surface"));
        assert_eq!(q[0].options[0].label, "Yes, the / popup (Recommended)");
        assert!(r.entries.iter().any(
            |e| matches!(e, Entry::Reply { text, .. } if text == "Do as you think it's better")
        ));
        assert!(r.entries.iter().any(|e| matches!(e, Entry::Tool { .. })));
    }

    #[test]
    fn a_permission_nobody_answered_is_kept_with_its_command() {
        let r = parse_run(include_str!(
            "fixtures/v1.0.1/run-lead-permission.synthetic.json"
        ))
        .unwrap();
        assert_eq!(r.status, "stopped");
        let Some(Entry::Approval {
            tool,
            summary,
            decision,
            ..
        }) = r.entries.last()
        else {
            panic!("expected an approval, got {:?}", r.entries.last());
        };
        assert_eq!(tool, "PowerShell");
        assert!(summary.as_deref().unwrap().contains("git log"));
        assert_eq!(*decision, None);
    }

    #[test]
    fn an_answered_permission_carries_its_decision() {
        let r = parse_run(
            &serde_json::json!({"events": [
                {"t":1,"kind":"approval","requestId":"a","tool":"Bash","summary":"ls"},
                {"t":2,"kind":"resolved","requestId":"a","decision":"allow"},
                {"t":3,"kind":"approval","requestId":"b","tool":"Bash","summary":"rm x"},
                {"t":4,"kind":"resolved","requestId":"b","decision":"deny"}
            ]})
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(&r.entries).unwrap(),
            serde_json::json!([
                {"kind":"approval","at":1,"tool":"Bash","summary":"ls","decision":"allow"},
                {"kind":"approval","at":3,"tool":"Bash","summary":"rm x","decision":"deny"}
            ])
        );
    }

    #[test]
    fn unknown_kinds_are_skipped_and_long_runs_keep_their_tail() {
        let mut events = vec![serde_json::json!({"t":1,"kind":"tool_result","text":"x"})];
        for i in 0..(ENTRIES_KEEP + 5) {
            events.push(serde_json::json!({"t": i, "kind": "text", "text": format!("m{i}")}));
        }
        events.push(serde_json::json!({"t":9,"kind":"question","questions":[{"question":""}]}));
        let r = parse_run(&serde_json::json!({"events": events}).to_string()).unwrap();
        assert_eq!(r.entries.len(), ENTRIES_KEEP);
        assert_eq!(r.dropped, 5);
        assert_eq!(
            r.entries.last(),
            Some(&Entry::Text {
                at: (ENTRIES_KEEP + 4) as u64,
                text: format!("m{}", ENTRIES_KEEP + 4)
            })
        );
    }

    #[test]
    fn ids_never_escape_the_runs_folder() {
        let base = Path::new("/cfg");
        assert!(run_path(base, "a0fcf91677", "2be2c3ec").is_some());
        assert!(run_path(base, "..", "x").is_none());
        assert!(run_path(base, "p", "../../secret").is_none());
        assert!(run_path(base, "p", "a/b").is_none());
        assert!(run_path(base, "", "x").is_none());
    }

    #[test]
    fn a_missing_record_is_none_and_bad_json_is_output_invalid() {
        let dir = std::env::temp_dir().join(format!("cohorte-run-{}", std::process::id()));
        assert_eq!(read_run(&dir, "p", "nope").unwrap(), None);
        assert_eq!(
            parse_run("{").unwrap_err().code,
            ErrorCode::CohorteOutputInvalid
        );
    }
}
