//! cli-companion (FRAN-11): the server the `francois` CLI talks to over a
//! per-user named pipe (Windows) or unix socket (macOS/Linux).
//!
//! Module map:
//!  * `mod.rs`      — the wire model (mirror of `contract/cli-companion.ts`
//!    for the methods this build serves), the `Host` seam the methods read
//!    through, and `start`/`stop`, the two calls `main.rs` makes.
//!  * `transport.rs` — address (FR-1), exclusive bind (FR-3), accept loop
//!    and the 16-connection cap (FR-4), the per-connection protocol (FR-5..9).
//!  * `methods.rs`  — dispatch + `version` / `sessions.list` / `agents.status`.
//!  * `resolve.rs`  — cwd -> session resolution (FR-18).
//!  * `wait.rs`     — `session.status` (FR-19) and the `session.wait` long-poll
//!    (FR-20, FRAN-13).
//!
//!  * `gate.rs`     — the `SpawnGate` seam, `session.spawn` types, `DenyAllGate` (FR-21).
//!  * `spawn.rs`    — `session.spawn` handler + shape validation (FR-22).
//!
//! Caller tokens and the turn-child environment (FR-10..14, FRAN-12) live in
//! the top-level `caller_identity` module: both this server and the session
//! engine read them, and neither may depend on the other.

pub(crate) mod gate;
mod methods;
mod resolve;
pub(crate) mod spawn;
mod transport;
#[cfg(unix)]
mod transport_unix;
#[cfg(windows)]
mod transport_windows;
mod wait;

use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Bump only on a breaking change to the hello/request/response shapes or to
/// method semantics (`contract/cli-companion.ts` `CLI_PROTOCOL_VERSION`).
pub const CLI_PROTOCOL_VERSION: u64 = 1;

/// `CliHello`. `caller` is kept raw so a present-but-malformed caller can be
/// refused (FR-13) instead of failing the hello or downgrading to anonymous.
/// No `Debug`: it may carry a token.
#[derive(Deserialize)]
pub(crate) struct CliHello {
    pub protocol: serde_json::Number,
    #[serde(default)]
    pub caller: Option<Value>,
}

/// Who a request runs as (FR-13). `Invalid` refuses every request of the
/// connection with `CLI_CALLER_INVALID` — never a silent downgrade.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Caller {
    Anonymous,
    Session(String),
    Invalid,
}

impl Caller {
    /// Authenticate a hello's `caller`: absent (or `null`) → anonymous; a
    /// `{ sessionId, token }` whose token is that session's live one → the
    /// session; anything else present → invalid.
    pub fn authenticate(raw: Option<&Value>, host: &dyn Host) -> Self {
        let Some(raw) = raw.filter(|v| !v.is_null()) else {
            return Caller::Anonymous;
        };
        let (Some(id), Some(token)) = (
            raw.get("sessionId").and_then(Value::as_str),
            raw.get("token").and_then(Value::as_str),
        ) else {
            return Caller::Invalid;
        };
        if host.verify_caller(id, token) {
            Caller::Session(id.to_string())
        } else {
            Caller::Invalid
        }
    }
    pub fn session_id(&self) -> Option<&str> {
        match self {
            Caller::Session(id) => Some(id),
            _ => None,
        }
    }
}

/// `CliResponse`. `id` echoes the request's, `-1` for hello/malformed/busy.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct CliResponse {
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

impl CliResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self {
            id,
            result: Some(result),
            error: None,
        }
    }
    pub fn err(id: Value, error: AppError) -> Self {
        Self {
            id,
            result: None,
            error: Some(error),
        }
    }
    /// The id used for rejections that happen before a request id is known.
    pub fn rejection(error: AppError) -> Self {
        Self::err(Value::from(-1), error)
    }
}

/// One tracked session as the methods see it.
pub(crate) use crate::session::CliSessionRow as SessionRow;
/// One session's `session.status` view (FR-19).
pub(crate) use crate::session::CliSessionState as SessionState;

/// What the methods read. Production: the live engine; tests: a fake.
pub(crate) trait Host: Send + Sync {
    /// The app package version (`VersionResult.app`).
    fn app_version(&self) -> String;
    /// Every tracked session, in creation order (FR-16).
    fn sessions(&self) -> Vec<SessionRow>;
    /// A session's agents in dispatch order; `None` when it does not exist.
    fn agents(&self, session_id: &str) -> Option<Vec<Value>>;
    /// FR-13: is `token` the live token of `session_id`? Constant time.
    fn verify_caller(&self, session_id: &str, token: &str) -> bool;
    /// A session's FR-19 state; `None` when it does not exist (or was removed).
    fn session_state(&self, session_id: &str) -> Option<SessionState>;
    /// The session-change generation (FR-20).
    fn change_generation(&self) -> u64;
    /// Sleep until the generation moves past `seen` or `timeout` passes.
    fn wait_change(&self, seen: u64, timeout: Duration) -> u64;
    /// The spawn gate (FR-21). Default: refuses everything until `orchestrator`
    /// supplies a real one.
    fn spawn_gate(&self) -> &dyn gate::SpawnGate {
        &gate::DenyAllGate
    }
}

struct AppHost(AppHandle);

impl Host for AppHost {
    fn app_version(&self) -> String {
        self.0.package_info().version.to_string()
    }
    fn sessions(&self) -> Vec<SessionRow> {
        self.0.state::<crate::session::Engine>().cli_rows(&self.0)
    }
    fn agents(&self, session_id: &str) -> Option<Vec<Value>> {
        self.0
            .state::<crate::session::Engine>()
            .cli_agents(session_id)
    }
    fn verify_caller(&self, session_id: &str, token: &str) -> bool {
        crate::caller_identity::registry().verify(session_id, token)
    }
    fn session_state(&self, session_id: &str) -> Option<SessionState> {
        self.0
            .state::<crate::session::Engine>()
            .cli_session_state(session_id, &self.0)
    }
    fn change_generation(&self) -> u64 {
        self.0
            .state::<crate::session::Engine>()
            .cli_changes()
            .generation()
    }
    fn wait_change(&self, seen: u64, timeout: Duration) -> u64 {
        self.0
            .state::<crate::session::Engine>()
            .cli_changes()
            .wait_past(seen, timeout)
    }
    fn spawn_gate(&self) -> &dyn gate::SpawnGate {
        match self.0.try_state::<gate::GateSlot>() {
            Some(slot) => slot.inner().0.as_ref(),
            None => &gate::DenyAllGate,
        }
    }
}

/// Managed state: the socket file this instance owns (unix), so `stop` unlinks
/// only a file it bound — never a live owner's.
#[derive(Default)]
struct CliServer {
    owned_socket: Mutex<Option<std::path::PathBuf>>,
}

/// Start the CLI server on its own thread. Never fails the app: any problem is
/// one log line and the app runs without a server (FR-3).
pub fn start(app: &AppHandle) {
    let app_id = app.config().identifier.clone();
    let address = match transport::address(&app_id) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("francois: cli server disabled — no address: {e}");
            return;
        }
    };
    // FR-10: turn children carry this build's address whether or not this
    // instance ends up serving it.
    crate::caller_identity::set_address(address.clone());
    let listener = match transport::bind(&address) {
        Ok(transport::Bind::Bound(l)) => l,
        Ok(transport::Bind::AlreadyServed) => {
            eprintln!("francois: cli server not started — {address} is served by another instance");
            return;
        }
        Err(e) => {
            eprintln!("francois: cli server disabled — cannot bind {address}: {e}");
            return;
        }
    };
    let state = CliServer::default();
    #[cfg(unix)]
    {
        *state.owned_socket.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(std::path::PathBuf::from(&address));
    }
    app.manage(state);
    let host: Arc<dyn Host> = Arc::new(AppHost(app.clone()));
    let spawned = std::thread::Builder::new()
        .name("cli-server".into())
        .spawn(move || transport::serve(listener, host));
    if let Err(e) = spawned {
        eprintln!("francois: cli server disabled — cannot spawn its thread: {e}");
    }
}

/// App exit: remove the socket file this instance bound. A serverless
/// instance owns nothing and removes nothing. (Windows pipes vanish with the
/// process.)
pub fn stop(app: &AppHandle) {
    if let Some(state) = app.try_state::<CliServer>() {
        let owned = state
            .owned_socket
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        if let Some(path) = owned {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
pub(crate) mod testutil {
    use super::*;

    /// A canned `Host`. `states` is the live part `session.status` /
    /// `session.wait` read; changing it through `set_state` / `remove` bumps
    /// `signal` the way `session::emit` does.
    #[derive(Default)]
    pub struct FakeHost {
        pub rows: Vec<SessionRow>,
        pub agents: Vec<(String, Vec<Value>)>,
        /// `(sessionId, token)` pairs `verify_caller` accepts.
        pub tokens: Vec<(String, String)>,
        pub states: Mutex<Vec<(String, String)>>,
        pub signal: crate::session::CliChangeSignal,
        /// The spawn gate; `None` ⇒ `DenyAllGate`.
        pub gate: Option<Arc<dyn gate::SpawnGate>>,
    }

    impl FakeHost {
        pub fn row(id: &str, name: &str, cwd: &str) -> SessionRow {
            SessionRow {
                id: id.into(),
                name: name.into(),
                cwd: cwd.into(),
                meta: serde_json::json!({ "id": id, "name": name, "cwd": cwd }),
            }
        }

        /// Set (or add) a session's status without signalling a change.
        pub fn set_state_silently(&self, id: &str, status: &str) {
            let mut states = self.states.lock().unwrap();
            match states.iter_mut().find(|(i, _)| i == id) {
                Some(entry) => entry.1 = status.into(),
                None => states.push((id.into(), status.into())),
            }
        }

        pub fn set_state(&self, id: &str, status: &str) {
            self.set_state_silently(id, status);
            self.signal.bump();
        }

        pub fn remove(&self, id: &str) {
            self.states.lock().unwrap().retain(|(i, _)| i != id);
            self.signal.bump();
        }
    }

    impl Host for FakeHost {
        fn app_version(&self) -> String {
            "9.9.9".into()
        }
        fn sessions(&self) -> Vec<SessionRow> {
            self.rows
                .iter()
                .map(|r| SessionRow {
                    id: r.id.clone(),
                    name: r.name.clone(),
                    cwd: r.cwd.clone(),
                    meta: r.meta.clone(),
                })
                .collect()
        }
        fn agents(&self, session_id: &str) -> Option<Vec<Value>> {
            self.rows.iter().find(|r| r.id == session_id)?;
            Some(
                self.agents
                    .iter()
                    .find(|(id, _)| id == session_id)
                    .map(|(_, a)| a.clone())
                    .unwrap_or_default(),
            )
        }
        fn verify_caller(&self, session_id: &str, token: &str) -> bool {
            self.tokens
                .iter()
                .any(|(id, t)| id == session_id && t == token)
        }
        fn session_state(&self, session_id: &str) -> Option<SessionState> {
            let states = self.states.lock().unwrap();
            let (id, status) = states.iter().find(|(i, _)| i == session_id)?;
            let waiting = matches!(status.as_str(), "awaiting_approval" | "awaiting_input");
            Some(SessionState {
                meta: serde_json::json!({ "id": id, "status": status }),
                waiting_on_user: waiting,
                settled: waiting || !matches!(status.as_str(), "starting" | "running"),
                agents_running: 0,
                cohorte: None,
                epic: None,
            })
        }
        fn change_generation(&self) -> u64 {
            self.signal.generation()
        }
        fn wait_change(&self, seen: u64, timeout: Duration) -> u64 {
            self.signal.wait_past(seen, timeout)
        }
        fn spawn_gate(&self) -> &dyn gate::SpawnGate {
            match &self.gate {
                Some(g) => g.as_ref(),
                None => &gate::DenyAllGate,
            }
        }
    }
}
