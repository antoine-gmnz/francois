//! cli-companion FR-8/FR-9 request parsing and dispatch, and the methods this
//! build serves: `version` (FR-15), `sessions.list` (FR-16), `agents.status`
//! (FR-17) and `session.spawn` (FR-21, via `spawn.rs`). Every request runs as
//! a `Caller` (FR-13/FR-14). `session.status` / `session.wait` live in `wait.rs`.

use super::gate::CallerSession;
use super::resolve::{resolve_cwd, Resolution, Rules};
use super::{spawn, Caller, CliResponse, Host, CLI_PROTOCOL_VERSION};
use crate::ipc::{AppError, ErrorCode};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionsListParams {
    parent_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AgentsStatusParams {
    session_id: Option<String>,
    cwd: Option<String>,
}

fn malformed() -> CliResponse {
    CliResponse::rejection(AppError::new(ErrorCode::InvalidInput, "malformed request"))
}

/// Parse one request line and answer it. Always returns a response.
pub(crate) fn handle_request(host: &dyn Host, caller: &Caller, line: &str) -> CliResponse {
    handle_request_with(host, caller, line, Rules::host())
}

pub(crate) fn handle_request_with(
    host: &dyn Host,
    caller: &Caller,
    line: &str,
    rules: Rules,
) -> CliResponse {
    let Ok(Value::Object(req)) = serde_json::from_str::<Value>(line) else {
        return malformed();
    };
    let (Some(id), Some(method)) = (
        req.get("id").filter(|v| v.is_number()).cloned(),
        req.get("method").and_then(Value::as_str),
    ) else {
        return malformed();
    };
    // FR-13: a caller that presented a bad token gets nothing at all.
    if *caller == Caller::Invalid {
        return CliResponse::err(
            id,
            AppError::new(
                ErrorCode::CliCallerInvalid,
                "invalid caller token — this session's token is wrong or no longer live",
            ),
        );
    }
    let params = req.get("params").cloned().unwrap_or(Value::Null);
    let outcome = match method {
        "version" => Ok(version(host)),
        "sessions.list" => sessions_list(host, params),
        "agents.status" => agents_status(host, caller, params, rules),
        "session.status" => super::wait::session_status(host, caller.session_id(), params),
        "session.wait" => super::wait::session_wait(host, caller.session_id(), params),
        // FR-14 (anonymous -> CLI_CALLER_REQUIRED) is enforced inside session_spawn,
        // before shape validation and the gate.
        "session.spawn" => {
            let me = caller.session_id().map(|id| CallerSession {
                session_id: id.to_string(),
            });
            spawn::session_spawn(host.spawn_gate(), me.as_ref(), params)
        }
        other => Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("unknown method: {other}"),
        )),
    };
    match outcome {
        Ok(result) => CliResponse::ok(id, result),
        Err(e) => CliResponse::err(id, e),
    }
}

fn invalid_params() -> AppError {
    AppError::new(ErrorCode::InvalidInput, "invalid params")
}

fn parse_params<T: for<'de> Deserialize<'de> + Default>(params: Value) -> Result<T, AppError> {
    if params.is_null() {
        return Ok(T::default());
    }
    serde_json::from_value(params).map_err(|_| invalid_params())
}

fn version(host: &dyn Host) -> Value {
    json!({ "app": host.app_version(), "protocol": CLI_PROTOCOL_VERSION })
}

fn sessions_list(host: &dyn Host, params: Value) -> Result<Value, AppError> {
    let p: SessionsListParams = parse_params(params)?;
    // `SessionMeta.parentId` does not exist until `orchestrator` adds it, so
    // no session is anyone's child yet (FR-16).
    if p.parent_id.is_some() {
        return Ok(json!({ "sessions": [] }));
    }
    let sessions: Vec<Value> = host.sessions().into_iter().map(|r| r.meta).collect();
    Ok(json!({ "sessions": sessions }))
}

fn agents_status(
    host: &dyn Host,
    caller: &Caller,
    params: Value,
    rules: Rules,
) -> Result<Value, AppError> {
    let p: AgentsStatusParams = parse_params(params)?;
    // FR-17 order: sessionId (exact) -> the authenticated caller's own
    // session -> cwd (FR-18).
    let session_id = if let Some(id) = p.session_id {
        id
    } else if let Some(own) = caller.session_id() {
        own.to_string()
    } else if let Some(cwd) = p.cwd {
        match resolve_cwd(&host.sessions(), &cwd, rules) {
            Resolution::One(id) => id,
            Resolution::NotFound => {
                return Err(AppError::new(
                    ErrorCode::SessionNotFound,
                    format!("no session contains {cwd}"),
                ))
            }
            Resolution::Ambiguous(c) => {
                let candidates: Vec<Value> = c
                    .into_iter()
                    .map(|(id, name)| json!({ "id": id, "name": name }))
                    .collect();
                return Err(AppError::with_detail(
                    ErrorCode::SessionAmbiguous,
                    format!("{} sessions share that directory", candidates.len()),
                    json!({ "candidates": candidates }),
                ));
            }
        }
    } else {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "agents.status requires sessionId or cwd",
        ));
    };
    match host.agents(&session_id) {
        Some(agents) => Ok(json!({ "sessionId": session_id, "agents": agents })),
        None => Err(AppError::new(ErrorCode::SessionNotFound, "no such session")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::testutil::FakeHost;

    fn host() -> FakeHost {
        FakeHost {
            rows: vec![
                FakeHost::row("s1", "api", "/work/api"),
                FakeHost::row("s2", "web", "/work/web"),
                FakeHost::row("s3", "web2", "/work/web"),
            ],
            agents: vec![(
                "s1".into(),
                vec![json!({ "id": "a1" }), json!({ "id": "a2" })],
            )],
            ..Default::default()
        }
    }

    const CS: Rules = Rules {
        case_insensitive: false,
        translate_mnt: false,
    };

    fn call(line: &str) -> Value {
        call_as(&Caller::Anonymous, line)
    }

    fn call_as(caller: &Caller, line: &str) -> Value {
        serde_json::to_value(handle_request_with(&host(), caller, line, CS)).unwrap()
    }

    #[test]
    fn version_reports_the_app_and_protocol() {
        assert_eq!(
            call(r#"{"id":1,"method":"version"}"#),
            json!({ "id": 1, "result": { "app": "9.9.9", "protocol": 1 } })
        );
    }

    #[test]
    fn sessions_list_returns_every_meta_in_host_order() {
        let r = call(r#"{"id":1,"method":"sessions.list"}"#);
        let ids: Vec<&str> = r["result"]["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["s1", "s2", "s3"]);
    }

    #[test]
    fn sessions_list_with_a_parent_id_is_empty_for_now() {
        assert_eq!(
            call(r#"{"id":1,"method":"sessions.list","params":{"parentId":"p"}}"#),
            json!({ "id": 1, "result": { "sessions": [] } })
        );
    }

    #[test]
    fn bad_params_are_invalid_input() {
        let r = call(r#"{"id":1,"method":"sessions.list","params":{"parentId":5}}"#);
        assert_eq!(r["error"]["code"], "INVALID_INPUT");
        let r = call(r#"{"id":1,"method":"agents.status","params":[]}"#);
        assert_eq!(r["error"]["code"], "INVALID_INPUT");
    }

    #[test]
    fn agents_status_by_session_id_keeps_dispatch_order() {
        let r = call(r#"{"id":1,"method":"agents.status","params":{"sessionId":"s1"}}"#);
        assert_eq!(r["result"]["sessionId"], "s1");
        assert_eq!(
            r["result"]["agents"],
            json!([{ "id": "a1" }, { "id": "a2" }])
        );
    }

    #[test]
    fn agents_status_of_a_session_without_agents_is_an_empty_list() {
        let r = call(r#"{"id":1,"method":"agents.status","params":{"sessionId":"s2"}}"#);
        assert_eq!(r["result"], json!({ "sessionId": "s2", "agents": [] }));
    }

    #[test]
    fn agents_status_unknown_session_id_is_session_not_found_even_with_a_cwd() {
        let r = call(
            r#"{"id":1,"method":"agents.status","params":{"sessionId":"zz","cwd":"/work/api"}}"#,
        );
        assert_eq!(r["error"]["code"], "SESSION_NOT_FOUND");
    }

    #[test]
    fn agents_status_resolves_a_cwd_inside_a_session() {
        let r = call(r#"{"id":7,"method":"agents.status","params":{"cwd":"/work/api/src"}}"#);
        assert_eq!(r["id"], 7);
        assert_eq!(r["result"]["sessionId"], "s1");
    }

    #[test]
    fn agents_status_ambiguous_cwd_lists_the_candidates() {
        let r = call(r#"{"id":1,"method":"agents.status","params":{"cwd":"/work/web"}}"#);
        assert_eq!(r["error"]["code"], "SESSION_AMBIGUOUS");
        assert_eq!(
            r["error"]["detail"]["candidates"],
            json!([{ "id": "s2", "name": "web" }, { "id": "s3", "name": "web2" }])
        );
    }

    #[test]
    fn agents_status_unmatched_cwd_is_session_not_found() {
        let r = call(r#"{"id":1,"method":"agents.status","params":{"cwd":"/elsewhere"}}"#);
        assert_eq!(r["error"]["code"], "SESSION_NOT_FOUND");
    }

    #[test]
    fn agents_status_without_selector_is_invalid_input() {
        let r = call(r#"{"id":1,"method":"agents.status"}"#);
        assert_eq!(r["error"]["code"], "INVALID_INPUT");
        assert_eq!(
            r["error"]["message"],
            "agents.status requires sessionId or cwd"
        );
    }

    #[test]
    fn an_unknown_method_echoes_the_id() {
        assert_eq!(
            call(r#"{"id":4,"method":"nope"}"#),
            json!({ "id": 4, "error": { "code": "INVALID_INPUT", "message": "unknown method: nope" } })
        );
    }

    #[test]
    fn session_status_and_wait_are_dispatched_as_the_caller() {
        let r = call(r#"{"id":3,"method":"session.status","params":{"sessionId":"zz"}}"#);
        assert_eq!(r["id"], 3);
        assert_eq!(r["error"]["code"], "SESSION_NOT_FOUND");
        let r = call(r#"{"id":4,"method":"session.wait","params":{"requestId":"r"}}"#);
        assert_eq!(r["id"], 4);
        assert_eq!(r["error"]["code"], "CLI_CALLER_REQUIRED");
        // The caller's own session reaches session.status, and a request it
        // does not own is CLI_CALLER_INVALID (FR-20).
        let me = Caller::Session("s1".into());
        let r = call_as(&me, r#"{"id":5,"method":"session.status"}"#);
        assert_eq!(
            r["error"]["code"], "SESSION_NOT_FOUND",
            "s1 has no live state in this fake"
        );
        assert_eq!(r["error"]["message"], "no such session: s1");
        let r = call_as(
            &me,
            r#"{"id":6,"method":"session.wait","params":{"requestId":"r"}}"#,
        );
        assert_eq!(r["error"]["code"], "CLI_CALLER_INVALID");
    }

    #[test]
    fn an_authenticated_spawn_is_validated_then_denied_by_the_v1_gate() {
        let me = Caller::Session("s1".into());
        let ok =
            r#"{"id":3,"method":"session.spawn","params":{"steps":[{"name":"a","task":"t"}]}}"#;
        let r = call_as(&me, ok);
        assert_eq!(r["id"], 3);
        assert_eq!(r["error"]["code"], "CLI_CAPABILITY_DENIED");
        assert_eq!(
            r["error"]["message"],
            "session spawn is not enabled for this session"
        );
        // Shape is checked before the gate: a bad step never reaches it.
        let bad =
            r#"{"id":3,"method":"session.spawn","params":{"steps":[{"name":"A","task":"t"}]}}"#;
        assert_eq!(call_as(&me, bad)["error"]["code"], "INVALID_INPUT");
    }

    #[test]
    fn an_anonymous_spawn_is_caller_required() {
        let r = call(r#"{"id":3,"method":"session.spawn","params":{}}"#);
        assert_eq!(r["id"], 3);
        assert_eq!(r["error"]["code"], "CLI_CALLER_REQUIRED");
    }

    #[test]
    fn an_invalid_caller_is_refused_on_every_method_with_its_id() {
        for m in ["version", "sessions.list", "agents.status", "session.spawn"] {
            let r = call_as(&Caller::Invalid, &format!(r#"{{"id":5,"method":"{m}"}}"#));
            assert_eq!(r["id"], 5, "{m}");
            assert_eq!(r["error"]["code"], "CLI_CALLER_INVALID", "{m}");
        }
    }

    #[test]
    fn an_invalid_caller_with_a_malformed_request_is_still_malformed() {
        let r = call_as(&Caller::Invalid, "not json");
        assert_eq!(r["id"], -1);
        assert_eq!(r["error"]["code"], "INVALID_INPUT");
    }

    #[test]
    fn agents_status_without_selector_reads_the_callers_own_session() {
        let r = call_as(
            &Caller::Session("s1".into()),
            r#"{"id":1,"method":"agents.status","params":{"cwd":"/work/web"}}"#,
        );
        assert_eq!(r["result"]["sessionId"], "s1", "caller wins over cwd");
        let r = call_as(
            &Caller::Session("s1".into()),
            r#"{"id":1,"method":"agents.status","params":{"sessionId":"s2"}}"#,
        );
        assert_eq!(r["result"]["sessionId"], "s2", "an explicit id wins");
    }

    #[test]
    fn anonymous_spawn_needs_a_caller() {
        let r = call(r#"{"id":2,"method":"session.spawn","params":{"steps":[]}}"#);
        assert_eq!(r["error"]["code"], "CLI_CALLER_REQUIRED");
    }

    #[test]
    fn the_dispatch_table_answers_only_four_methods() {
        for m in ["version", "sessions.list", "agents.status", "session.spawn"] {
            let r = call(&format!(r#"{{"id":1,"method":"{m}"}}"#));
            assert_ne!(r["error"]["message"], format!("unknown method: {m}"), "{m}");
        }
        for m in [
            "approval.answer",
            "question.answer",
            "permissions.decide",
            "permission.decide",
            "session.approve",
            "session.answer",
            "session.send",
            "session.stop",
            "",
        ] {
            let r = call(&format!(r#"{{"id":1,"method":"{m}"}}"#));
            assert_eq!(r["error"]["message"], format!("unknown method: {m}"), "{m}");
        }
    }

    #[test]
    fn malformed_requests_get_id_minus_one() {
        for line in [
            "not json",
            "[]",
            "null",
            r#"{"method":"version"}"#,
            r#"{"id":"1","method":"version"}"#,
            r#"{"id":1}"#,
            r#"{"id":1,"method":5}"#,
        ] {
            assert_eq!(
                call(line),
                json!({ "id": -1, "error": { "code": "INVALID_INPUT", "message": "malformed request" } }),
                "{line}"
            );
        }
    }
}
