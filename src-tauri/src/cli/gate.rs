//! cli-companion FR-21 / §5.2: the `SpawnGate` seam `orchestrator` replaces,
//! the serde mirrors of the `session.spawn` types (`contract/cli-companion.ts`
//! §5.1), and `DenyAllGate`, the v1 gate that refuses everything.

use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use std::sync::mpsc;

/// uuid-v4, minted by the gate.
pub(crate) type SpawnRequestId = String;

/// `SpawnStep`. Unknown fields are ignored on purpose (FR-23: a stray `parent`
/// is never read). `permission_mode` stays a string so validation can name the
/// field; the four legal values are checked in `spawn.rs`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpawnStep {
    pub name: String,
    pub task: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<Vec<i64>>,
    /// jira-epic-cohorte FR-28: a Jira key makes it a ticket step; `model`, `permissionMode`,
    /// `worktree`, `branch` and `baseRef` are then cohorte's and refused (`spawn.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket: Option<String>,
}

/// `SessionSpawnParams`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionSpawnParams {
    pub steps: Vec<SpawnStep>,
}

/// One accepted step in `SpawnRequestState::Accepted`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcceptedStep {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub queued: bool,
}

/// `SpawnRequestState`, tagged on `state`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum SpawnRequestState {
    #[serde(rename_all = "camelCase")]
    AwaitingApproval { request_id: SpawnRequestId },
    #[serde(rename_all = "camelCase")]
    Accepted {
        request_id: SpawnRequestId,
        steps: Vec<AcceptedStep>,
    },
    #[serde(rename_all = "camelCase")]
    Denied {
        request_id: SpawnRequestId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

impl SpawnRequestState {
    pub(crate) fn request_id(&self) -> &SpawnRequestId {
        match self {
            Self::AwaitingApproval { request_id }
            | Self::Accepted { request_id, .. }
            | Self::Denied { request_id, .. } => request_id,
        }
    }
}

/// The authenticated caller of a spawn: the session whose token was presented
/// (FR-13). The parent of every spawned session (FR-23).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CallerSession {
    pub session_id: String,
}

/// The only thing `orchestrator` replaces.
pub(crate) trait SpawnGate: Send + Sync {
    fn submit(
        &self,
        caller: &CallerSession,
        req: SessionSpawnParams,
    ) -> Result<SpawnRequestState, AppError>;
    fn state(
        &self,
        caller: &CallerSession,
        id: &SpawnRequestId,
    ) -> Result<SpawnRequestState, AppError>;
    /// Registers a waiter; the gate sends every state change of any request on
    /// it and drops the sender once the receiver is gone (FR-20).
    fn subscribe(&self) -> mpsc::Receiver<SpawnRequestState>;
}

/// Managed state: the gate the app serves (orchestrator FR-6). Owned here, as
/// a trait object, so `cli` never names `orchestrator` (which names `cli`);
/// the crate root fills it. Absent ⇒ `DenyAllGate`.
pub(crate) struct GateSlot(pub(crate) std::sync::Arc<dyn SpawnGate>);

/// v1 gate: refuses every spawn. No request ever exists, so asking after one
/// is asking after someone else's (`CLI_CALLER_INVALID`).
pub(crate) struct DenyAllGate;

fn denied() -> AppError {
    AppError::new(
        ErrorCode::CliCapabilityDenied,
        "session spawn is not enabled for this session",
    )
}

impl SpawnGate for DenyAllGate {
    fn submit(
        &self,
        _caller: &CallerSession,
        _req: SessionSpawnParams,
    ) -> Result<SpawnRequestState, AppError> {
        Err(denied())
    }
    fn state(
        &self,
        _caller: &CallerSession,
        id: &SpawnRequestId,
    ) -> Result<SpawnRequestState, AppError> {
        Err(AppError::new(
            ErrorCode::CliCallerInvalid,
            format!("spawn request {id} does not belong to this session"),
        ))
    }
    fn subscribe(&self) -> mpsc::Receiver<SpawnRequestState> {
        // The sender is dropped at once: nothing will ever be sent.
        mpsc::channel().1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn caller() -> CallerSession {
        CallerSession {
            session_id: "s1".into(),
        }
    }

    #[test]
    fn request_states_round_trip_the_contract_shapes() {
        let cases = [
            json!({ "requestId": "r", "state": "awaitingApproval" }),
            json!({ "requestId": "r", "state": "accepted",
                    "steps": [{ "name": "a", "sessionId": "s", "queued": false },
                              { "name": "b", "queued": true }] }),
            json!({ "requestId": "r", "state": "denied", "reason": "no" }),
            json!({ "requestId": "r", "state": "denied" }),
        ];
        for c in cases {
            let s: SpawnRequestState = serde_json::from_value(c.clone()).unwrap();
            assert_eq!(serde_json::to_value(&s).unwrap(), c);
        }
    }

    #[test]
    fn deny_all_refuses_submit_with_the_pinned_message() {
        let g = DenyAllGate;
        let req = SessionSpawnParams { steps: vec![] };
        let v = serde_json::to_value(g.submit(&caller(), req).unwrap_err()).unwrap();
        assert_eq!(v["code"], "CLI_CAPABILITY_DENIED");
        assert_eq!(
            v["message"],
            "session spawn is not enabled for this session"
        );
        // No request exists, so none is the caller's.
        let v = serde_json::to_value(g.state(&caller(), &"r".to_string()).unwrap_err()).unwrap();
        assert_eq!(v["code"], "CLI_CALLER_INVALID");
    }

    #[test]
    fn request_id_reads_every_variant() {
        for s in [
            SpawnRequestState::AwaitingApproval {
                request_id: "a".into(),
            },
            SpawnRequestState::Accepted {
                request_id: "a".into(),
                steps: vec![],
            },
            SpawnRequestState::Denied {
                request_id: "a".into(),
                reason: None,
            },
        ] {
            assert_eq!(s.request_id(), "a");
        }
    }

    #[test]
    fn deny_all_subscribe_is_disconnected() {
        let rx = DenyAllGate.subscribe();
        assert!(matches!(
            rx.recv_timeout(std::time::Duration::from_millis(50)),
            Err(mpsc::RecvTimeoutError::Disconnected)
        ));
    }
}
