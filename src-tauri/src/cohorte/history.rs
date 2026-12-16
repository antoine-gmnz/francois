//! cohorte-lisible CL-7 (FRAN-82): the feature's history as `autopilot --status`
//! carries it — `stages[]` (one agent run each) and `decisions[]` (a checkpoint
//! answer, a question the decider settled, …).
//!
//! Read tolerantly (Cohorte's shapes are not pinned) and **bounded**: a long
//! drive accumulates decisions, and every poll ships the whole state over IPC,
//! so only the newest [`DECISIONS_KEEP`] decisions / [`STAGES_KEEP`] stages are
//! kept and every string is cut at a char boundary.

use super::documents::{objects, s, s_or};
use super::{Decision, DecisionSource, Stage};
use serde_json::Value;

/// Newest decisions kept per feature.
pub(super) const DECISIONS_KEEP: usize = 20;
/// Newest stages kept per feature (a build → review → fix loop is ~3 per round).
pub(super) const STAGES_KEEP: usize = 60;
/// Prose fields (question, rationale, quote, note).
const TEXT_MAX: usize = 600;
/// Short fields (stage, model, status, by, kind, ref, an option label, ids, dates).
const WORD_MAX: usize = 160;
/// Options listed per decision.
const OPTIONS_KEEP: usize = 12;
/// A rationale carries the person's own words (`jira::mirror::abandon_reason` posts
/// them to Jira), so it keeps far more than other prose.
const RATIONALE_MAX: usize = 4000;

/// `t` cut to at most `max` chars, with `…` marking the cut.
pub(super) fn clip(t: String, max: usize) -> String {
    if t.chars().count() <= max {
        return t;
    }
    let mut out: String = t.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn word(x: &Value, key: &str) -> Option<String> {
    s(x, key).map(|v| clip(v, WORD_MAX))
}

fn text(x: &Value, key: &str) -> Option<String> {
    s(x, key).map(|v| clip(v, TEXT_MAX))
}

/// The last `keep` items, oldest first.
fn newest<T>(mut all: Vec<T>, keep: usize) -> Vec<T> {
    let skip = all.len().saturating_sub(keep);
    all.drain(..skip);
    all
}

pub(super) fn parse_stages(feature: &Value) -> Vec<Stage> {
    newest(
        objects(feature, "stages").map(parse_stage).collect(),
        STAGES_KEEP,
    )
}

pub(super) fn parse_decisions(feature: &Value) -> Vec<Decision> {
    newest(
        objects(feature, "decisions").map(parse_decision).collect(),
        DECISIONS_KEEP,
    )
}

fn parse_stage(x: &Value) -> Stage {
    Stage {
        stage: clip(s_or(x, "stage", ""), WORD_MAX),
        run_id: word(x, "runId").filter(|r| !r.is_empty()),
        model: word(x, "model"),
        status: clip(s_or(x, "status", ""), WORD_MAX),
        cost_usd: x.get("costUsd").and_then(Value::as_f64),
        started_at: word(x, "startedAt"),
        ended_at: word(x, "endedAt"),
        note: text(x, "note"),
    }
}

fn parse_decision(x: &Value) -> Decision {
    Decision {
        stage: clip(s_or(x, "stage", ""), WORD_MAX),
        question: clip(s_or(x, "question", ""), TEXT_MAX),
        options: x
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|o| o.as_str().or_else(|| o.get("label")?.as_str()))
            .take(OPTIONS_KEEP)
            // Same limit as `chosen`, so a picked option still equals it.
            .map(|o| clip(o.to_owned(), TEXT_MAX))
            .collect(),
        chosen: clip(s_or(x, "chosen", ""), TEXT_MAX),
        by: clip(s_or(x, "by", ""), WORD_MAX),
        source: x.get("source").filter(|v| v.is_object()).map(parse_source),
        rationale: s(x, "rationale")
            .map(|r| clip(r, RATIONALE_MAX))
            .filter(|r| !r.is_empty()),
        at: clip(s_or(x, "at", ""), WORD_MAX),
    }
}

fn parse_source(x: &Value) -> DecisionSource {
    DecisionSource {
        kind: clip(s_or(x, "kind", ""), WORD_MAX),
        reference: word(x, "ref").filter(|r| !r.is_empty()),
        quote: text(x, "quote").filter(|q| !q.is_empty()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::documents::{parse_feature, parse_status};
    use crate::cohorte::WaitingCode;
    use serde_json::json;

    const ANSWER_AT: &str = include_str!("fixtures/v1.0.1/status-cp2-answer-at-terminal.json");
    const NO_CONTROL: &str = include_str!("fixtures/v1.0.1/status-no-control.json");

    #[test]
    fn a_status_round_trips_stages_and_decisions_to_the_contract_shape() {
        let d = parse_status(ANSWER_AT, None, 0).unwrap();
        let v = serde_json::to_value(&d.state).unwrap();
        let stages = v["feature"]["stages"].as_array().unwrap();
        assert_eq!(stages.len(), 3);
        assert_eq!(
            stages[0],
            json!({"stage":"build","runId":"83ed867b","model":"sonnet","status":"done",
                   "costUsd":0.5,"startedAt":"2026-12-14T14:17:23.791Z",
                   "endedAt":"2026-12-14T14:17:25.849Z","note":null})
        );
        assert!(stages[2]["costUsd"].is_null());
        assert_eq!(stages[2]["status"], "stopped");

        let decisions = v["feature"]["decisions"].as_array().unwrap();
        assert_eq!(decisions.len(), 2);
        // A checkpoint answer: no options, no source → both absent on the wire.
        let cp1 = decisions[0].as_object().unwrap();
        assert!(!cp1.contains_key("options") && !cp1.contains_key("source"));
        assert_eq!(cp1["by"], "remote");
        assert_eq!(
            decisions[1],
            json!({"stage":"build","question":"Which validation library?",
                   "options":["zod (Recommended)","yup"],"chosen":"zod (Recommended)",
                   "by":"decider",
                   "source":{"kind":"spec","ref":"§5","quote":"zod everywhere"},
                   "rationale":"the spec says zod (haiku, 3/3)","at":"2026-12-14T14:17:23.845Z"})
        );
    }

    #[test]
    fn a_running_status_keeps_its_open_stage() {
        let d = parse_status(NO_CONTROL, None, 0).unwrap();
        let f = &d.state.feature;
        assert_eq!(f.stages.len(), 2);
        assert_eq!(f.stages[1].status, "running");
        assert_eq!(f.stages[1].ended_at, None);
        assert_eq!(f.decisions.len(), 2);
        let src = f.decisions[1].source.as_ref().unwrap();
        assert_eq!(
            (src.kind.as_str(), src.reference.as_deref()),
            ("spec", Some("§5"))
        );
    }

    #[test]
    fn every_status_fixture_parses() {
        for doc in [
            include_str!("fixtures/v1.0.1/status-framing.json"),
            include_str!("fixtures/v1.0.1/status-cp1.json"),
            include_str!("fixtures/v1.0.1/status-after-cancel.json"),
            include_str!("fixtures/v1.0.1/status-pause-pending.json"),
            include_str!("fixtures/v1.0.1/status-abandoned-with-plan.synthetic.json"),
            include_str!("fixtures/v1.0.1/status-question.synthetic.json"),
        ] {
            let d = parse_status(doc, None, 0).unwrap();
            serde_json::to_value(&d.state).unwrap();
        }
    }

    #[test]
    fn a_real_abandoned_status_carries_its_plan_runs_and_decisions() {
        // Captured from cohorte 4.2.0, then brought to the 1.x shape by hand: abandoning is a
        // person's decision, so the capture script has none.
        let d = parse_status(
            include_str!("fixtures/v1.0.1/status-abandoned-with-plan.synthetic.json"),
            None,
            0,
        )
        .unwrap();
        let f = &d.state.feature;
        assert_eq!(f.phase, "abandoned");
        let plan = f.plan.as_ref().unwrap();
        assert!(plan.summary.starts_with("The '/' command popup"));
        assert_eq!(plan.criteria.len(), 6);
        assert_eq!(plan.surfaces[0].key, "frontend");
        assert_eq!(plan.size.as_deref(), Some("S"));
        assert_eq!(f.stages[0].stage, "learn");
        assert_eq!(f.stages[0].run_id.as_deref(), Some("f2d0b904"));
        assert_eq!(f.lead_run_id.as_deref(), Some("2be2c3ec"));
        assert_eq!(f.project_id.as_deref(), Some("a0fcf91677"));
        assert_eq!(f.stages[0].status, "running");
        assert_eq!(f.decisions[0].chosen, "abandon");
        assert!(f.created_at.is_some());
        assert_eq!(d.state.waiting.code, WaitingCode::None);
    }

    #[test]
    fn plan_stages_and_decisions_are_read_tolerantly() {
        let f = json!({
            "id":"a","phase":"abandoned","createdAt":"2026-12-07T16:20:59Z",
            "plan":{"summary":"s","criteria":[{"id":"C1","text":"one"},"two",3],
                    "surfaces":[{"key":"frontend","tasks":["t1",{"x":1}]}],
                    "risks":["r"],"assumptions":[],"questions":[{"question":"q?"}],"size":"S"},
            "stages":[{"stage":"learn","model":"sonnet","status":"running","costUsd":null,
                       "startedAt":"2026-12-07T16:54:48Z","endedAt":null,"note":"abandoned"}, 7],
            "decisions":[{"stage":"cp1","question":"Abandon","chosen":"abandon","by":"human",
                          "rationale":"","at":"2026-12-07T16:54:48Z",
                          "options":["a",{"label":"b"},3],"source":"spec"}]
        });
        let feat = parse_feature(&f).unwrap();
        let plan = feat.plan.unwrap();
        assert_eq!(plan.criteria.len(), 2);
        assert_eq!(plan.criteria[1].id, "C2");
        assert_eq!(plan.surfaces[0].tasks, vec!["t1"]);
        assert_eq!(plan.questions, vec!["q?"]);
        assert_eq!(feat.stages.len(), 1);
        assert_eq!(feat.stages[0].cost_usd, None);
        assert_eq!(feat.decisions[0].rationale, None);
        assert_eq!(feat.decisions[0].options, vec!["a", "b"]);
        assert_eq!(feat.decisions[0].source, None);
        assert_eq!(feat.created_at.as_deref(), Some("2026-12-07T16:20:59Z"));
        let bare = parse_feature(&json!({"id":"b","phase":"framing","plan":null})).unwrap();
        assert!(bare.plan.is_none() && bare.stages.is_empty() && bare.decisions.is_empty());
        // Absent arrays are empty vectors, which still serialize as `[]` (the contract's
        // `stages?` / `decisions?` are optional only for older documents and other sources).
        let v = serde_json::to_value(&bare).unwrap();
        assert_eq!(v["stages"], json!([]));
    }

    #[test]
    fn only_the_newest_decisions_and_stages_are_kept() {
        let decisions: Vec<Value> = (0..DECISIONS_KEEP + 5)
            .map(|i| json!({"stage":"build","question":format!("q{i}"),"chosen":"x","by":"decider","at":""}))
            .collect();
        let stages: Vec<Value> = (0..STAGES_KEEP + 3)
            .map(|i| json!({"stage":format!("s{i}"),"status":"done"}))
            .collect();
        let f = parse_feature(
            &json!({"id":"a","phase":"autopilot","decisions":decisions,"stages":stages}),
        )
        .unwrap();
        assert_eq!(f.decisions.len(), DECISIONS_KEEP);
        assert_eq!(f.decisions[0].question, "q5");
        assert_eq!(
            f.decisions.last().unwrap().question,
            format!("q{}", DECISIONS_KEEP + 4)
        );
        assert_eq!(f.stages.len(), STAGES_KEEP);
        assert_eq!(f.stages[0].stage, "s3");
    }

    #[test]
    fn long_strings_are_cut_at_a_char_boundary() {
        let long = "é§—".repeat(2000);
        let f = parse_feature(&json!({"id":"a","phase":"autopilot","decisions":[{
            "stage":long,"question":long,"chosen":long,"by":"decider","rationale":long,"at":"",
            "options":(0..40).map(|_| long.clone()).collect::<Vec<_>>(),
            "source":{"kind":"spec","ref":long,"quote":long}}]}))
        .unwrap();
        let d = &f.decisions[0];
        assert_eq!(d.question.chars().count(), TEXT_MAX);
        assert!(d.question.ends_with('…'));
        assert_eq!(d.stage.chars().count(), WORD_MAX);
        assert_eq!(
            d.rationale.as_deref().unwrap().chars().count(),
            RATIONALE_MAX
        );
        assert_eq!(d.options.len(), OPTIONS_KEEP);
        // A picked option stays equal to `chosen` after the cut.
        assert_eq!(d.options[0], d.chosen);
        let src = d.source.as_ref().unwrap();
        assert_eq!(src.reference.as_deref().unwrap().chars().count(), WORD_MAX);
        assert_eq!(src.quote.as_deref().unwrap().chars().count(), TEXT_MAX);
    }

    #[test]
    fn clip_leaves_short_strings_alone() {
        assert_eq!(clip("abc".into(), 3), "abc");
        assert_eq!(clip("abcd".into(), 3), "ab…");
    }
}
