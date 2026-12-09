//! cli-companion FR-8/FR-9 request parsing and dispatch, and the three read
//! methods this build serves: `version` (FR-15), `sessions.list` (FR-16),
//! `agents.status` (FR-17).

use super::resolve::{resolve_cwd, Resolution, Rules};
use super::{CliResponse, Host, CLI_PROTOCOL_VERSION};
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
pub(crate) fn handle_request(host: &dyn Host, line: &str) -> CliResponse {
    handle_request_with(host, line, Rules::host())
}

pub(crate) fn handle_request_with(host: &dyn Host, line: &str, rules: Rules) -> CliResponse {
    let Ok(Value::Object(req)) = serde_json::from_str::<Value>(line) else {
        return malformed();
    };
    let (Some(id), Some(method)) = (
        req.get("id").filter(|v| v.is_number()).cloned(),
        req.get("method").and_then(Value::as_str),
    ) else {
        return malformed();
    };
    let params = req.get("params").cloned().unwrap_or(Value::Null);
    let outcome = match method {
        "version" => Ok(version(host)),
        "sessions.list" => sessions_list(host, params),
        "agents.status" => agents_status(host, params, rules),
        // session.status / session.wait / session.spawn are FRAN-13 / FRAN-14:
        // until they land they are unknown to this build (FR-9).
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

fn agents_status(host: &dyn Host, params: Value, rules: Rules) -> Result<Value, AppError> {
    let p: AgentsStatusParams = parse_params(params)?;
    // FR-17 order: sessionId (exact) -> [authenticated caller's own session,
    // FRAN-12] -> cwd (FR-18).
    let session_id = if let Some(id) = p.session_id {
        id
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
        }
    }

    fn call(line: &str) -> Value {
        const CS: Rules = Rules {
            case_insensitive: false,
            translate_mnt: false,
        };
        serde_json::to_value(handle_request_with(&host(), line, CS)).unwrap()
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
    fn later_tickets_methods_are_unknown_for_now() {
        for m in ["session.status", "session.wait", "session.spawn"] {
            let r = call(&format!(r#"{{"id":2,"method":"{m}"}}"#));
            assert_eq!(r["error"]["message"], format!("unknown method: {m}"));
            assert_eq!(r["id"], 2);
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
