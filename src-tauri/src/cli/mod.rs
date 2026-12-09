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
//!
//! Not here yet: caller tokens (FR-10..14, FRAN-12), `session.status` /
//! `session.wait` (FRAN-13), `session.spawn` + the spawn gate (FRAN-14). Those
//! method names get the FR-9 `unknown method` answer until then.

mod methods;
mod resolve;
mod transport;
#[cfg(unix)]
mod transport_unix;
#[cfg(windows)]
mod transport_windows;

use crate::ipc::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

/// Bump only on a breaking change to the hello/request/response shapes or to
/// method semantics (`contract/cli-companion.ts` `CLI_PROTOCOL_VERSION`).
pub const CLI_PROTOCOL_VERSION: u64 = 1;

/// `CliHello`. `caller` is parsed so a newer client's hello is accepted, and
/// ignored: until FRAN-12 lands every caller is anonymous.
#[derive(Deserialize, Debug)]
pub(crate) struct CliHello {
    pub protocol: serde_json::Number,
    #[allow(dead_code)] // reason: read by FRAN-12 (FR-13 authentication); parsed now so the wire is stable
    #[serde(default)]
    pub caller: Option<Value>,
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

/// What the methods read. Production: the live engine; tests: a fake.
pub(crate) trait Host: Send + Sync {
    /// The app package version (`VersionResult.app`).
    fn app_version(&self) -> String;
    /// Every tracked session, in creation order (FR-16).
    fn sessions(&self) -> Vec<SessionRow>;
    /// A session's agents in dispatch order; `None` when it does not exist.
    fn agents(&self, session_id: &str) -> Option<Vec<Value>>;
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

    /// A canned `Host`.
    #[derive(Default)]
    pub struct FakeHost {
        pub rows: Vec<SessionRow>,
        pub agents: Vec<(String, Vec<Value>)>,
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
    }
}
