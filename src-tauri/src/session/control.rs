//! the stdio control channel: AskUserQuestion parking and permission asks.

use serde::{Deserialize, Serialize};
use serde_json::Value;

// ---------- session questions (specs/session-questions.md) ----------
//
// The stdio control channel: every session turn runs with `--input-format
// stream-json --permission-prompt-tool stdio`, so the CLI emits `control_request`
// lines instead of silently stripping AskUserQuestion from the toolset. Only
// AskUserQuestion parks a turn (FR-6); every other permission ask is denied
// instantly (FR-8) and unknown subtypes get an error response (FR-9), so the CLI
// can never park on something Francois does not render.

/// Mirrors QuestionOption in contract/common.ts. Lenient on missing fields (FR-7).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct QuestionOption {
    #[serde(default)]
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) preview: Option<String>,
    /// design 13c: the recommended pick, lifted out of the label's own
    /// `(Recommended)` suffix by `parse_questions`. Skipped when false so the
    /// persisted block JSON is unchanged for every card that has no
    /// recommendation (contract: `recommended?: boolean`).
    #[serde(default, skip_serializing_if = "is_false")]
    pub(crate) recommended: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Mirrors SessionQuestion in contract/common.ts. multiSelect defaults to false
/// when absent (FR-7); everything renders verbatim.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SessionQuestion {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) id: Option<String>,
    #[serde(rename = "isOther", default, skip_serializing_if = "Option::is_none")]
    pub(crate) is_other: Option<bool>,
    #[serde(rename = "isSecret", default, skip_serializing_if = "Option::is_none")]
    pub(crate) is_secret: Option<bool>,
    #[serde(default)]
    pub(crate) question: String,
    #[serde(default)]
    pub(crate) header: String,
    #[serde(default)]
    pub(crate) options: Vec<QuestionOption>,
    #[serde(rename = "multiSelect", default)]
    pub(crate) multi_select: bool,
}

/// permission-guardrails FR-12: what the CLI is told when the user denies a call.
/// (Replaces session-questions' blanket "not supported yet" deny — every gated
/// call now parks on an approval card instead.)
pub const PERMISSION_DENY_MSG: &str = "Francois: the user denied this tool call.";

/// design 13c: the AskUserQuestion convention for "I recommend this one" is a
/// `(Recommended)` suffix appended to the option's own label. True iff the label
/// ends in that marker, case- and spacing-insensitive. The label is NOT rewritten
/// — it stays the canonical answer value the CLI matches against (FR-12), so
/// only the frontend's rendering drops the marker.
pub fn is_recommended_label(label: &str) -> bool {
    let t = label.trim_end();
    let Some(open) = t.rfind('(') else {
        return false;
    };
    t.ends_with(')')
        && t[open + 1..t.len() - 1]
            .trim()
            .eq_ignore_ascii_case("recommended")
}

/// FR-7: parse the AskUserQuestion input leniently. None ⇔ no non-empty
/// `questions` array (or unparseable entries) → auto-deny, no card.
pub fn parse_questions(input: &Value) -> Option<Vec<SessionQuestion>> {
    let arr = input.get("questions")?.as_array()?;
    if arr.is_empty() {
        return None;
    }
    let mut questions: Vec<SessionQuestion> = arr
        .iter()
        .map(|q| serde_json::from_value::<SessionQuestion>(q.clone()).ok())
        .collect::<Option<Vec<_>>>()?;
    // A wire-level `recommended: true` is honoured as-is; otherwise it is
    // derived from the label. Never cleared — the flag only ever goes on.
    for q in &mut questions {
        for o in &mut q.options {
            o.recommended = o.recommended || is_recommended_label(&o.label);
        }
    }
    Some(questions)
}

/// §5.5 allow response: `updatedInput` = verbatim original input + the answers map.
pub fn allow_response(request_id: &str, input: &Value, answers: &Value) -> Value {
    let mut updated = input.clone();
    if let Some(obj) = updated.as_object_mut() {
        obj.insert("answers".into(), answers.clone());
    }
    serde_json::json!({ "type": "control_response", "response": {
        "subtype": "success", "request_id": request_id,
        "response": { "behavior": "allow", "updatedInput": updated } } })
}

/// §5.5 deny response (FR-7 malformed / FR-8 other tools / FR-13 best-effort).
pub fn deny_response(request_id: &str, message: &str) -> Value {
    serde_json::json!({ "type": "control_response", "response": {
        "subtype": "success", "request_id": request_id,
        "response": { "behavior": "deny", "message": message } } })
}

/// §5.5 error response for unsupported control_request subtypes (FR-9).
pub fn error_response(request_id: &str) -> Value {
    serde_json::json!({ "type": "control_response", "response": {
        "subtype": "error", "request_id": request_id, "error": "unsupported control request" } })
}

/// Allow response for a non-question tool (the `allowGit` auto-approve path):
/// echo the original input verbatim as `updatedInput` with behavior "allow".
pub fn allow_tool_response(request_id: &str, input: &Value) -> Value {
    serde_json::json!({ "type": "control_response", "response": {
        "subtype": "success", "request_id": request_id,
        "response": { "behavior": "allow", "updatedInput": input } } })
}

/// True iff a Bash `can_use_tool` input invokes git/gh/glab directly — the first
/// whitespace token of `input.command` is `git`, `gh` or `glab`. Compound commands
/// (`cd x && git …`) are intentionally NOT matched: only the leading program
/// counts, so nothing else can ride along on an auto-approval.
pub fn is_git_command(input: &Value) -> bool {
    input
        .get("command")
        .and_then(|c| c.as_str())
        .map(|cmd| {
            matches!(
                cmd.split_whitespace().next(),
                Some("git") | Some("gh") | Some("glab")
            )
        })
        .unwrap_or(false)
}

/// What to do with an inbound `control_request` line. Pure; unit-tested.
pub enum ControlDecision {
    /// AskUserQuestion with well-formed input: park it (session-questions FR-6).
    Ask {
        request_id: String,
        input: Value,
        questions: Vec<SessionQuestion>,
    },
    /// Any other gated tool call: park an approval card (permission-guardrails
    /// FR-1(d)) — this is what replaced session-questions' blanket deny.
    Permission {
        request_id: String,
        tool_name: String,
        input: Value,
        reason: AskReason,
    },
    /// Answer immediately with this control_response payload (FR-7/9 + allowGit).
    Respond(Value),
}

/// hook-diagnostics: WHY the CLI raised a `can_use_tool` — its optional
/// `decision_reason`, `decision_reason_type` (e.g. `hook`) and
/// `decision_reason_hook_event` (e.g. `PreToolUse`). A PreToolUse hook that
/// answers `ask` arrives here even in bypassPermissions mode. Each field is
/// `None` when absent or blank (every pre-2.1.3xx CLI, and a plain gate).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AskReason {
    pub reason: Option<String>,
    pub kind: Option<String>,
    pub hook_event: Option<String>,
}

impl AskReason {
    pub fn from_request(req: Option<&Value>) -> AskReason {
        let field = |key: &str| {
            req.and_then(|r| r.get(key))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        };
        AskReason {
            reason: field("decision_reason"),
            kind: field("decision_reason_type"),
            hook_event: field("decision_reason_hook_event"),
        }
    }

    /// Copy onto the ask the frontend receives (`PermissionAsk.decisionReason*`).
    pub fn apply_to(self, ask: &mut crate::permissions::PermissionAsk) {
        ask.decision_reason = self.reason;
        ask.decision_reason_type = self.kind;
        ask.decision_reason_hook_event = self.hook_event;
    }
}

pub fn decide_control_request(v: &Value, allow_git: bool) -> ControlDecision {
    decide_control_request_for(v, allow_git, false)
}

/// orchestrator FR-5: true iff a Bash `can_use_tool` input is one of the two
/// `francois` shapes an orchestrator may run without asking.
pub fn is_orchestrator_francois_command(input: &Value) -> bool {
    input
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(crate::orchestrator::allow::is_auto_allowed)
}

/// [`decide_control_request`] for a session whose `orchestrator` flag is known:
/// an orchestrator additionally auto-allows the FR-5 `francois` grammar.
pub fn decide_control_request_for(
    v: &Value,
    allow_git: bool,
    orchestrator: bool,
) -> ControlDecision {
    let request_id = v
        .get("request_id")
        .and_then(|r| r.as_str())
        .unwrap_or("")
        .to_string();
    let req = v.get("request");
    let subtype = req
        .and_then(|r| r.get("subtype"))
        .and_then(|s| s.as_str())
        .unwrap_or("");
    if subtype != "can_use_tool" {
        return ControlDecision::Respond(error_response(&request_id));
    }
    let tool = req
        .and_then(|r| r.get("tool_name"))
        .and_then(|t| t.as_str())
        .unwrap_or("");
    let input = req
        .and_then(|r| r.get("input"))
        .cloned()
        .unwrap_or(Value::Null);
    if tool != "AskUserQuestion" {
        // permission-guardrails FR-1(c): the allowGit fast path is evaluated
        // BEFORE parking, so an allowGit session still auto-approves a direct
        // git/gh Bash call with no card (pre-feature parity, §3 flow 8).
        // A project hook that explicitly asked (e.g. a guard confirming a
        // `git push` on the default branch) is never auto-approved: the fast
        // path only stands in for Claude Code's own permission prompt.
        let reason = AskReason::from_request(req);
        let hook_asked = reason.kind.as_deref() == Some("hook");
        if allow_git && !hook_asked && tool == "Bash" && is_git_command(&input) {
            return ControlDecision::Respond(allow_tool_response(&request_id, &input));
        }
        // orchestrator FR-5: same standing as the allowGit fast path — it only
        // stands in for Claude Code's own prompt, never for a hook's explicit ask.
        if orchestrator && !hook_asked && tool == "Bash" && is_orchestrator_francois_command(&input)
        {
            return ControlDecision::Respond(allow_tool_response(&request_id, &input));
        }
        // FR-1(d): everything else parks an approval card.
        return ControlDecision::Permission {
            request_id,
            tool_name: tool.to_string(),
            input,
            reason,
        };
    }
    match parse_questions(&input) {
        Some(questions) => ControlDecision::Ask {
            request_id,
            input,
            questions,
        },
        None => ControlDecision::Respond(deny_response(
            &request_id,
            "malformed AskUserQuestion input",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::testutil::*;
    use serde_json::json;

    #[test]
    fn control_request_ask_user_question_parks_with_verbatim_questions() {
        // FR-6/FR-7: AskUserQuestion parks — request_id + verbatim input kept for
        // the eventual allow response, questions parsed verbatim for the card.
        let ControlDecision::Ask {
            request_id,
            input,
            questions,
        } = decide_control_request(&ask_fixture(), false)
        else {
            panic!("expected Ask");
        };
        assert_eq!(request_id, "req-1");
        assert_eq!(input, ask_fixture()["request"]["input"]); // verbatim (FR-11)
        assert_eq!(questions.len(), 1);
        assert_eq!(questions[0].question, "Which color do you prefer?");
        assert_eq!(questions[0].header, "Color");
        assert!(!questions[0].multi_select);
        assert_eq!(questions[0].options[1].label, "Blue");
        assert_eq!(questions[0].options[1].description, "The color blue");
        assert_eq!(questions[0].options[1].preview, None);
    }

    #[test]
    fn control_request_parsing_is_lenient_on_optional_fields() {
        // FR-7: multiSelect defaults to false when absent; preview passes through.
        let v = json!({ "type": "control_request", "request_id": "r", "request": {
            "subtype": "can_use_tool", "tool_name": "AskUserQuestion",
            "input": { "questions": [{ "question": "Q", "header": "H",
                "options": [{ "label": "A", "description": "d", "preview": "p" }] }] } } });
        let ControlDecision::Ask { questions, .. } = decide_control_request(&v, false) else {
            panic!("expected Ask");
        };
        assert!(!questions[0].multi_select);
        assert_eq!(questions[0].options[0].preview.as_deref(), Some("p"));
    }

    #[test]
    fn recommended_label_matches_only_a_trailing_marker() {
        // design 13c: the marker is a trailing `(Recommended)`, case- and
        // spacing-insensitive. Anything else in the parentheses, or the word
        // anywhere but at the end, is just part of the label.
        assert!(is_recommended_label("Keep auto-submit (Recommended)"));
        assert!(is_recommended_label("Keep auto-submit (recommended)   "));
        assert!(is_recommended_label("Keep auto-submit ( RECOMMENDED )"));
        assert!(is_recommended_label("(Recommended)"));
        assert!(!is_recommended_label("Recommended"));
        assert!(!is_recommended_label("(Recommended) first"));
        assert!(!is_recommended_label("Use the recommended defaults"));
        assert!(!is_recommended_label("Rebuild (fast)"));
        assert!(!is_recommended_label(""));
    }

    #[test]
    fn parse_questions_lifts_the_recommendation_out_of_the_label() {
        // design 13c: the flag goes on, the label stays verbatim — it is the
        // answer value the CLI matches against (FR-12).
        let v = json!({ "questions": [{ "question": "Q", "header": "H", "options": [
            { "label": "Wire it fully (Recommended)", "description": "d" },
            { "label": "Frontend only", "description": "d" }] }] });
        let qs = parse_questions(&v).expect("parsed");
        assert_eq!(qs[0].options[0].label, "Wire it fully (Recommended)");
        assert!(qs[0].options[0].recommended);
        assert!(!qs[0].options[1].recommended);
    }

    #[test]
    fn parse_questions_honours_a_wire_level_recommended_flag() {
        // Never cleared: a CLI that starts sending the flag outright keeps it,
        // marker or no marker.
        let v = json!({ "questions": [{ "question": "Q", "header": "H", "options": [
            { "label": "A", "description": "d", "recommended": true }] }] });
        let qs = parse_questions(&v).expect("parsed");
        assert!(qs[0].options[0].recommended);
    }

    #[test]
    fn unrecommended_options_serialize_without_the_flag() {
        // `recommended?: boolean` — false is absent, so every persisted block
        // written before design 13c round-trips byte-identical.
        let o = QuestionOption {
            label: "A".into(),
            description: "d".into(),
            preview: None,
            recommended: false,
        };
        assert_eq!(
            serde_json::to_string(&o).unwrap(),
            r#"{"label":"A","description":"d"}"#
        );
        let on = QuestionOption {
            recommended: true,
            ..o
        };
        assert_eq!(
            serde_json::to_string(&on).unwrap(),
            r#"{"label":"A","description":"d","recommended":true}"#
        );
    }

    #[test]
    fn control_request_other_tool_parks_a_permission_ask() {
        // permission-guardrails FR-1(d): what session-questions FR-8 used to deny
        // outright now parks an approval card, carrying the request verbatim.
        let v = json!({ "type": "control_request", "request_id": "req-9", "request": {
            "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": "npm test" } } });
        let ControlDecision::Permission {
            request_id,
            tool_name,
            input,
            reason,
        } = decide_control_request(&v, false)
        else {
            panic!("expected Permission");
        };
        assert_eq!(request_id, "req-9");
        assert_eq!(tool_name, "Bash");
        assert_eq!(input, json!({ "command": "npm test" })); // FR-3: verbatim
                                                             // hook-diagnostics: a request without decision_reason* carries none.
        assert_eq!(reason, AskReason::default());
    }

    #[test]
    fn a_hook_ask_capture_carries_its_decision_reason() {
        // Real claude 2.1.326 captures (production argv): a PreToolUse hook
        // answering `ask` raises can_use_tool in default AND bypass mode.
        for fixture in [
            include_str!("stream/fixtures/hook-ask-default.ndjson"),
            include_str!("stream/fixtures/hook-ask-bypass.ndjson"),
        ] {
            let line = fixture
                .lines()
                .find(|l| l.contains("\"control_request\""))
                .expect("fixture has a control_request");
            let v: Value = serde_json::from_str(line).unwrap();
            let ControlDecision::Permission { reason, .. } = decide_control_request(&v, false)
            else {
                panic!("expected Permission");
            };
            assert_eq!(
                reason,
                AskReason {
                    reason: Some("stub-gate: ASKME needs confirmation".into()),
                    kind: Some("hook".into()),
                    hook_event: Some("PreToolUse".into()),
                }
            );
        }
    }

    #[test]
    fn blank_decision_reason_fields_read_as_absent() {
        let req = json!({ "decision_reason": "  ", "decision_reason_type": "rule" });
        assert_eq!(
            AskReason::from_request(Some(&req)),
            AskReason {
                reason: None,
                kind: Some("rule".into()),
                hook_event: None,
            }
        );
    }

    #[test]
    fn permission_deny_message_is_the_fr12_text() {
        assert_eq!(
            deny_response("r", PERMISSION_DENY_MSG),
            json!({ "type": "control_response", "response": {
                "subtype": "success", "request_id": "r", "response": { "behavior": "deny",
                "message": "Francois: the user denied this tool call." } } })
        );
    }

    #[test]
    fn allow_git_never_auto_approves_a_hook_ask() {
        let v = json!({
            "type": "control_request",
            "request_id": "r1",
            "request": {
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "input": { "command": "git push origin main" },
                "decision_reason": "gate: push to the default branch needs confirmation",
                "decision_reason_type": "hook",
                "decision_reason_hook_event": "PreToolUse"
            }
        });
        match decide_control_request(&v, true) {
            ControlDecision::Permission { reason, .. } => {
                assert_eq!(reason.kind.as_deref(), Some("hook"));
            }
            _ => panic!("a hook ask must park a card even with allowGit"),
        }
        // Without a hook reason the fast path still applies.
        let mut plain = v.clone();
        let req = plain["request"].as_object_mut().unwrap();
        req.remove("decision_reason");
        req.remove("decision_reason_type");
        req.remove("decision_reason_hook_event");
        assert!(matches!(
            decide_control_request(&plain, true),
            ControlDecision::Respond(_)
        ));
    }

    #[test]
    fn allow_git_auto_approves_only_direct_git_gh_and_glab_calls() {
        let bash = |cmd: &str| {
            json!({ "type": "control_request", "request_id": "g", "request": {
                "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": cmd } } })
        };
        // permission-guardrails FR-1(c): allowGit is evaluated BEFORE parking, so
        // it still answers instantly; everything else now parks a card instead of
        // being denied.
        let parks = |v: &Value, allow_git: bool| -> bool {
            matches!(
                decide_control_request(v, allow_git),
                ControlDecision::Permission { .. }
            )
        };

        // allowGit on: a direct git/gh call is allowed with the input echoed verbatim.
        let commit = bash("git commit -m \"x\"");
        let ControlDecision::Respond(payload) = decide_control_request(&commit, true) else {
            panic!("expected Respond");
        };
        assert_eq!(payload["response"]["response"]["behavior"], "allow");
        assert_eq!(
            payload["response"]["response"]["updatedInput"],
            commit["request"]["input"]
        );
        assert!(!parks(&bash("gh pr create"), true));
        assert!(!parks(&bash("glab mr list"), true));
        assert!(parks(&bash("glab mr list"), false));
        assert!(parks(&bash("sh -c \"glab mr list\""), true));

        // allowGit on but NOT a direct git call → no fast path; the user decides.
        assert!(parks(&bash("rm -rf /"), true));
        assert!(parks(&bash("cd x && git push"), true)); // nothing rides along
        assert!(parks(&bash("github-cli status"), true));

        // allowGit off → even a git call goes to a card.
        assert!(parks(&bash("git commit -m x"), false));
    }

    #[test]
    fn control_request_unknown_subtype_gets_error_response() {
        // FR-9: never let the CLI park on something we don't render.
        let v = json!({ "type": "control_request", "request_id": "req-2",
            "request": { "subtype": "hook_callback" } });
        let ControlDecision::Respond(payload) = decide_control_request(&v, false) else {
            panic!("expected Respond");
        };
        assert_eq!(
            payload,
            json!({ "type": "control_response", "response": {
                "subtype": "error", "request_id": "req-2", "error": "unsupported control request" } })
        );
    }

    #[test]
    fn control_request_malformed_questions_denies() {
        // FR-7: an input with no non-empty questions array is auto-denied, no card.
        for input in [
            json!({}),
            json!({ "questions": [] }),
            json!({ "questions": "x" }),
        ] {
            let v = json!({ "type": "control_request", "request_id": "r", "request": {
                "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": input } });
            let ControlDecision::Respond(payload) = decide_control_request(&v, false) else {
                panic!("expected Respond");
            };
            assert_eq!(payload["response"]["response"]["behavior"], "deny");
            assert_eq!(
                payload["response"]["response"]["message"],
                "malformed AskUserQuestion input"
            );
        }
    }

    #[test]
    fn allow_response_merges_verbatim_input_with_answers() {
        // FR-11/FR-12 + §5.5: updatedInput = verbatim original input + answers map.
        let input = ask_fixture()["request"]["input"].clone();
        let answers = json!({ "Which color do you prefer?": "Blue" });
        let payload = allow_response("req-1", &input, &answers);
        let mut expected_input = input.clone();
        expected_input["answers"] = answers.clone();
        assert_eq!(
            payload,
            json!({ "type": "control_response", "response": {
                "subtype": "success", "request_id": "req-1",
                "response": { "behavior": "allow", "updatedInput": expected_input } } })
        );
    }

    fn bash_request(cmd: &str, hook: bool) -> Value {
        let mut req = json!({ "subtype": "can_use_tool", "tool_name": "Bash",
            "input": { "command": cmd } });
        if hook {
            req["decision_reason_type"] = json!("hook");
        }
        json!({ "type": "control_request", "request_id": "o", "request": req })
    }

    fn auto_allowed(v: &Value, orchestrator: bool) -> bool {
        match decide_control_request_for(v, false, orchestrator) {
            ControlDecision::Respond(p) => {
                assert_eq!(p["response"]["response"]["behavior"], "allow");
                assert_eq!(
                    p["response"]["response"]["updatedInput"],
                    v["request"]["input"]
                );
                true
            }
            ControlDecision::Permission { .. } => false,
            ControlDecision::Ask { .. } => panic!("Bash never parks a question"),
        }
    }

    const PLAN: &str = "francois session spawn --plan - --json <<'EOF'
{\"steps\":[]}
EOF";

    #[test]
    fn orchestrator_auto_allows_the_francois_grammar_and_nothing_else() {
        // orchestrator FR-5 / §9: both shapes pass with no card …
        assert!(auto_allowed(
            &bash_request("francois sessions", false),
            true
        ));
        assert!(auto_allowed(&bash_request(PLAN, false), true));
        // … and the named counterexamples still ask.
        for cmd in [
            "francois sessions; rm -rf .",
            "echo | francois sessions",
            "francois session spawn --plan - <<EOF
{}
EOF",
            "francois ext install x",
            "git status",
        ] {
            assert!(!auto_allowed(&bash_request(cmd, false), true), "{cmd:?}");
        }
        // Only Bash: the same command on another tool parks.
        let other = json!({ "type": "control_request", "request_id": "o", "request": {
            "subtype": "can_use_tool", "tool_name": "Monitor",
            "input": { "command": "francois sessions" } } });
        assert!(!auto_allowed(&other, true));
    }

    #[test]
    fn ordinary_sessions_never_get_the_francois_auto_allow() {
        for cmd in ["francois sessions", PLAN] {
            assert!(!auto_allowed(&bash_request(cmd, false), false), "{cmd:?}");
            // The legacy two-argument entry point is the non-orchestrator one.
            assert!(matches!(
                decide_control_request(&bash_request(cmd, false), true),
                ControlDecision::Permission { .. }
            ));
        }
    }

    #[test]
    fn a_hook_ask_is_never_auto_allowed_for_an_orchestrator() {
        assert!(!auto_allowed(
            &bash_request("francois sessions", true),
            true
        ));
        assert!(!auto_allowed(&bash_request(PLAN, true), true));
    }

    #[test]
    fn the_turn_snapshot_flags_only_an_orchestrator_never_a_child() {
        use crate::orchestrator::OrchestratorMarker;
        use crate::session::application::TurnMode;
        use crate::session::turn::build_turn_context;
        use crate::session::Session;
        let flag = |configure: &dyn Fn(&mut Session)| {
            let mut s = test_session();
            configure(&mut s);
            let engine = test_engine_with(s);
            let ctx = build_turn_context(&engine, "s1", "b".into(), "t".into(), TurnMode::Normal)
                .unwrap();
            ctx.orchestrator
        };
        assert!(!flag(&|_| {}));
        assert!(!flag(&|s| s.parent_id = Some("orch".into())));
        assert!(flag(&|s| s.orchestrator = Some(OrchestratorMarker {
            scope: vec![],
            epic: None
        })));
    }
}
