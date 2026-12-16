//! JSON-RPC 2.0 over NDJSON, as ACP agents actually speak it (spike FRAN-2,
//! `specs/research/acp-transport.md` §3/§4.1): messages are told apart **by
//! key**, never by position (codex-acp serializes `id` after `result`); ids are
//! integers or strings and the agent's own request ids start at `0`, so an id
//! is never tested for truthiness; a response to an id this client never sent
//! (Grok's `"skills-reload"`) is an orphan the transport drops.
use serde_json::{json, Value};

/// A JSON-RPC id. Kept typed so `1` and `"1"` never collide.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum RequestId {
    Integer(i64),
    String(String),
}

impl RequestId {
    fn parse(value: &Value) -> Option<Self> {
        match value {
            Value::Number(n) => n.as_i64().map(Self::Integer),
            Value::String(s) => Some(Self::String(s.clone())),
            _ => None,
        }
    }
    pub(crate) fn to_value(&self) -> Value {
        match self {
            Self::Integer(n) => json!(n),
            Self::String(s) => json!(s),
        }
    }
}

/// One decoded line.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Envelope {
    /// Agent → client request: it waits for our response with the same `id`.
    Request {
        id: RequestId,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    Success {
        id: RequestId,
        result: Value,
    },
    Failure {
        id: RequestId,
        code: i64,
        message: String,
    },
}

/// Decode one frame. `None` for anything that is not a JSON-RPC object we can
/// route — the caller treats that as noise, not as a dead connection, because
/// agents print the odd non-protocol line.
pub(crate) fn decode(frame: &str) -> Option<Envelope> {
    let value: Value = serde_json::from_str(frame).ok()?;
    let object = value.as_object()?;
    let id = object.get("id").and_then(RequestId::parse);
    if let Some(method) = object.get("method").and_then(Value::as_str) {
        let params = object.get("params").cloned().unwrap_or(Value::Null);
        return Some(match id {
            Some(id) => Envelope::Request {
                id,
                method: method.to_string(),
                params,
            },
            None => Envelope::Notification {
                method: method.to_string(),
                params,
            },
        });
    }
    let id = id?;
    if let Some(error) = object.get("error") {
        return Some(Envelope::Failure {
            id,
            code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
            message: readable(error),
        });
    }
    Some(Envelope::Success {
        id,
        result: object.get("result").cloned().unwrap_or(Value::Null),
    })
}

/// An error object as one line: its message, plus `data` when it is a string
/// (Grok's `"no auth method id provided"`).
fn readable(error: &Value) -> String {
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("request failed");
    let mut text = match error.get("data").and_then(Value::as_str) {
        Some(data) if !data.is_empty() => format!("{message}: {data}"),
        _ => message.to_string(),
    };
    text.truncate(text.floor_char_boundary(500));
    text
}

pub(crate) fn request(id: &RequestId, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id.to_value(), "method": method, "params": params})
}

pub(crate) fn notification(method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "method": method, "params": params})
}

pub(crate) fn response(id: &RequestId, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id.to_value(), "result": result})
}

pub(crate) fn error_response(id: &RequestId, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id.to_value(), "error": {"code": code, "message": message}})
}

/// JSON-RPC "method not found" — what a client answers for a capability it
/// never advertised (`fs/*`, `terminal/*`) or an extension it does not know.
pub(crate) const METHOD_NOT_FOUND: i64 = -32601;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_a_method_with_an_id_and_id_zero_is_an_id() {
        let line = r#"{"jsonrpc":"2.0","id":0,"method":"fs/read_text_file","params":{"path":"a"}}"#;
        assert_eq!(
            decode(line),
            Some(Envelope::Request {
                id: RequestId::Integer(0),
                method: "fs/read_text_file".into(),
                params: json!({"path": "a"}),
            })
        );
    }

    #[test]
    fn a_notification_has_no_id() {
        let line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"x":1}}"#;
        assert!(
            matches!(decode(line), Some(Envelope::Notification { method, .. }) if method == "session/update")
        );
    }

    #[test]
    fn responses_are_read_by_key_whatever_the_key_order() {
        // codex-acp writes `id` after `result` (spike §2.1).
        let line = r#"{"jsonrpc":"2.0","result":{"ok":true},"id":7}"#;
        assert_eq!(
            decode(line),
            Some(Envelope::Success {
                id: RequestId::Integer(7),
                result: json!({"ok": true}),
            })
        );
    }

    #[test]
    fn string_and_integer_ids_never_collide() {
        let orphan = r#"{"jsonrpc":"2.0","id":"skills-reload","result":{"result":{"reloaded":1}}}"#;
        assert!(
            matches!(decode(orphan), Some(Envelope::Success { id: RequestId::String(s), .. }) if s == "skills-reload")
        );
        assert_ne!(RequestId::String("1".into()), RequestId::Integer(1));
    }

    #[test]
    fn an_error_carries_its_code_and_a_readable_message_with_its_data() {
        let line = r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}"#;
        assert_eq!(
            decode(line),
            Some(Envelope::Failure {
                id: RequestId::Integer(2),
                code: -32000,
                message: "Authentication required: no auth method id provided".into(),
            })
        );
    }

    #[test]
    fn non_protocol_lines_decode_to_nothing() {
        assert_eq!(decode("Downloading grok..."), None);
        assert_eq!(decode("[1,2]"), None);
        assert_eq!(decode(r#"{"jsonrpc":"2.0","result":1}"#), None);
    }

    #[test]
    fn builders_write_the_wire_shapes() {
        let id = RequestId::Integer(3);
        assert_eq!(
            request(&id, "session/new", json!({})),
            json!({"jsonrpc":"2.0","id":3,"method":"session/new","params":{}})
        );
        assert_eq!(
            response(&RequestId::Integer(0), Value::Null),
            json!({"jsonrpc":"2.0","id":0,"result":null})
        );
        assert_eq!(
            error_response(&RequestId::String("x".into()), METHOD_NOT_FOUND, "no"),
            json!({"jsonrpc":"2.0","id":"x","error":{"code":-32601,"message":"no"}})
        );
        assert_eq!(
            notification("session/cancel", json!({"sessionId":"s"})),
            json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s"}})
        );
    }
}
