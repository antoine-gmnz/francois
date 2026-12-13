//! The Tauri commands over the saved connections (jira-multi-account §5.4, MJ-2): `jira_status`,
//! `jira_test`, `jira_connect`, `jira_disconnect`, `jira_remove_connection`,
//! `jira_rename_connection`. The rules are in `connections`; here they meet the app's config
//! directory, its threads and its event channel. No command returns or emits a token.

use super::commands::{config_dir, data_dir, JiraState};
use super::connection::{should_reprobe, Connection};
use super::connections::not_found;
use super::settings_file::{self, Accounts};
use super::{load_settings, JiraConnectInput, JiraConnection, JiraEvent, EVENT_CHANNEL};
use crate::ipc::{AppError, IpcResult};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

fn emit(app: &AppHandle, connection: &JiraConnection) {
    let _ = app.emit(
        EVENT_CHANNEL,
        JiraEvent::Connection {
            connection: connection.clone(),
        },
    );
}

/// Runs one connection's probe in its own thread and tells the frontend what it said.
fn probe_in_thread(
    app: &AppHandle,
    c: &Arc<Connection>,
    probe: fn(&Connection) -> Option<JiraConnection>,
) {
    let (app, c) = (app.clone(), c.clone());
    std::thread::spawn(move || {
        if let Some(view) = probe(&c) {
            emit(&app, &view);
        }
    });
}

/// FR-1 / FR-10: reads the registry, importing an older version's connection first (`.setup()`,
/// before the sessions load). A few small files; nothing is sent to Jira here. A registry that
/// cannot be read is said by the commands, not here. Then FR-28: `jira.json` says which
/// connection each mapping is of. A migration that fails leaves its file for the next start.
pub fn load_connections(app: &AppHandle) {
    let _ = attach_mappings(app);
}

/// FR-28.
fn attach_mappings(app: &AppHandle) -> Result<(), AppError> {
    settings_file::migrate(&data_dir(app)?, &accounts(app)?)
}

/// The registry, as `jira.json` is checked and written against it.
pub(super) fn accounts(app: &AppHandle) -> Result<Accounts, AppError> {
    app.state::<Arc<JiraState>>()
        .connections
        .accounts(&config_dir(app)?)
}

pub(super) fn find(app: &AppHandle, id: &str) -> Result<Arc<Connection>, AppError> {
    app.state::<Arc<JiraState>>()
        .connections
        .find(&config_dir(app)?, id)
}

pub(super) fn all(app: &AppHandle) -> Result<Vec<Arc<Connection>>, AppError> {
    app.state::<Arc<JiraState>>()
        .connections
        .all(&config_dir(app)?)
}

/// The first connection. Only `commands::first_account` asks for it (FR-25).
pub(super) fn first(app: &AppHandle) -> Result<Arc<Connection>, AppError> {
    app.state::<Arc<JiraState>>()
        .connections
        .first(&config_dir(app)?)
}

/// FR-1: every Jira command answers `INTERNAL` while the registry cannot be read — also those
/// that need no connection.
pub fn check_connections(app: &AppHandle) -> Result<(), AppError> {
    all(app).map(|_| ())
}

/// FR-6: an auth failure re-probes the connection it came from, off the command's thread.
pub(super) fn after<T>(app: &AppHandle, c: &Arc<Connection>, result: &Result<T, AppError>) {
    if result.as_ref().err().is_some_and(should_reprobe) {
        probe_in_thread(app, c, Connection::reprobe_if_idle);
    }
}

/// FR-6: Jira was turned back on — every connection is asked again.
pub(super) fn reprobe_all(app: &AppHandle) {
    for c in all(app).unwrap_or_default() {
        probe_in_thread(app, &c, Connection::reprobe_if_idle);
    }
}

/// francois:jira:status — every connection, in registry order, at once. One not probed yet is
/// `checking`, and its result comes as a `connection` event — unless Jira is turned off, when
/// nothing is asked (JT FR-11b).
#[tauri::command(async)]
pub fn jira_status(app: AppHandle) -> IpcResult<Vec<JiraConnection>> {
    let run = || {
        let all = all(&app)?;
        let views = all.iter().map(|c| c.view()).collect();
        let on = data_dir(&app)
            .and_then(|dir| load_settings(&dir))
            .is_ok_and(|s| s.enabled);
        for c in all.iter().filter(|c| on && c.is_checking()) {
            probe_in_thread(&app, c, Connection::first_probe);
        }
        Ok::<_, AppError>(views)
    };
    run().into()
}

/// francois:jira:test — `JiraConnectionInput { connectionId }`. Re-probes that one.
#[tauri::command(async)]
pub fn jira_test(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    connection_id: String,
) -> IpcResult<JiraConnection> {
    let result = config_dir(&app)
        .and_then(|dir| state.connections.find(&dir, &connection_id))
        .and_then(|c| c.probe().ok_or_else(|| not_found(&connection_id)));
    if let Ok(c) = &result {
        emit(&app, c);
    }
    result.into()
}

/// francois:jira:connect — `JiraConnectInput { connectionId?, label?, site, email, token }`
/// (FR-3): adds an account, or replaces the token of the one it names or already is.
#[tauri::command(async)]
pub fn jira_connect(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    input: JiraConnectInput,
) -> IpcResult<JiraConnection> {
    let result = config_dir(&app).and_then(|dir| state.connections.connect(&dir, input));
    if let Ok(c) = &result {
        // FR-28: the first connection gets the mappings saved before there was one.
        if all(&app).is_ok_and(|l| l.len() == 1) {
            let _ = attach_mappings(&app);
        }
        emit(&app, c);
    }
    result.into()
}

/// francois:jira:disconnect — `JiraConnectionInput { connectionId }` (FR-7): forgets its token;
/// the account, its mappings and options stay.
#[tauri::command(async)]
pub fn jira_disconnect(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    connection_id: String,
) -> IpcResult<JiraConnection> {
    let result =
        config_dir(&app).and_then(|dir| state.connections.disconnect(&dir, &connection_id));
    tell(&app, &state, &connection_id);
    result.into()
}

/// francois:jira:removeConnection — `JiraConnectionInput { connectionId }` → `void` (FR-8).
/// Its mappings and options go with it; sessions, work records and the mirror memory are not touched.
#[tauri::command(async)]
pub fn jira_remove_connection(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    connection_id: String,
) -> IpcResult<()> {
    let known = all(&app).is_ok_and(|l| l.iter().any(|c| c.id() == connection_id));
    let result = config_dir(&app).and_then(|dir| {
        let data = data_dir(&app)?;
        state.connections.remove(&dir, &data, &connection_id)
    });
    if known && !tell(&app, &state, &connection_id) {
        let _ = app.emit(
            EVENT_CHANNEL,
            JiraEvent::ConnectionRemoved { connection_id },
        );
    }
    result.into()
}

/// After a disconnect or a remove, done or stopped half-way: where this connection stands now.
/// False when there is none any more.
fn tell(app: &AppHandle, state: &JiraState, id: &str) -> bool {
    let c = config_dir(app).and_then(|dir| state.connections.find(&dir, id));
    if let Ok(c) = &c {
        emit(app, &c.view());
    }
    c.is_ok()
}

/// francois:jira:renameConnection — `JiraRenameConnectionInput { connectionId, label }` (FR-4).
#[tauri::command(async)]
pub fn jira_rename_connection(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    connection_id: String,
    label: String,
) -> IpcResult<JiraConnection> {
    let result =
        config_dir(&app).and_then(|dir| state.connections.rename(&dir, &connection_id, &label));
    if let Ok(c) = &result {
        emit(&app, c);
    }
    result.into()
}
