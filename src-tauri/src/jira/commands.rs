//! The `francois:jira:<verb>` Tauri command surface for JI-2 (contract/jira-tickets.ts):
//! `jira_status`, `jira_test`, `jira_list`, `jira_get`. Commands never reject for a domain
//! failure — every one resolves an `IpcResult` (§Conventions); Jira being unreachable or signed
//! out is a typed error and nothing else in the app is affected.

use super::acli::AcliClient;
use super::connection::{self, ConnectionCache};
use super::tickets::Service;
use super::{
    load_settings, JiraConnection, JiraEvent, JiraListData, JiraSettings, JiraTicketDetail,
    EVENT_CHANNEL,
};
use crate::ipc::{AppError, ErrorCode, IpcResult};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct JiraState {
    service: Service,
    connection: ConnectionCache,
}

impl Default for JiraState {
    fn default() -> Self {
        JiraState {
            service: Service::new(Box::new(AcliClient::default())),
            connection: ConnectionCache::default(),
        }
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn settings(app: &AppHandle) -> Result<JiraSettings, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::new(ErrorCode::Internal, "No app data directory."))?;
    load_settings(&dir)
}

fn emit_connection(app: &AppHandle, connection: &JiraConnection) {
    let _ = app.emit(
        EVENT_CHANNEL,
        JiraEvent::Connection {
            connection: connection.clone(),
        },
    );
}

/// FR-4: an auth failure makes the cached connection stale — re-probe off the command's thread
/// and tell the frontend.
fn after<T>(app: &AppHandle, result: &Result<T, AppError>) {
    if let Err(e) = result {
        if connection::should_reprobe(e) {
            let app = app.clone();
            std::thread::spawn(move || {
                let state = app.state::<Arc<JiraState>>();
                if let Some(c) = state
                    .connection
                    .reprobe_if_idle(state.service.client.as_ref(), now_ms())
                {
                    emit_connection(&app, &c);
                }
            });
        }
    }
}

/// francois:jira:status
#[tauri::command(async)]
pub fn jira_status(state: State<'_, Arc<JiraState>>) -> IpcResult<JiraConnection> {
    Ok::<_, AppError>(
        state
            .connection
            .get_or_probe(state.service.client.as_ref(), now_ms()),
    )
    .into()
}

/// francois:jira:test — re-probe.
#[tauri::command(async)]
pub fn jira_test(app: AppHandle, state: State<'_, Arc<JiraState>>) -> IpcResult<JiraConnection> {
    let c = state
        .connection
        .probe(state.service.client.as_ref(), now_ms());
    emit_connection(&app, &c);
    Ok::<_, AppError>(c).into()
}

/// francois:jira:list — `JiraListInput { jql?, countOnly?, refresh? }`.
#[tauri::command(async)]
pub fn jira_list(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    jql: Option<String>,
    count_only: Option<bool>,
    refresh: Option<bool>,
) -> IpcResult<JiraListData> {
    if refresh == Some(true) {
        state.service.cache.clear();
    }
    let result = settings(&app).and_then(|s| {
        state
            .service
            .list(&s, jql.as_deref(), count_only.unwrap_or(false))
    });
    after(&app, &result);
    result.into()
}

/// francois:jira:get — `JiraKeyInput { key }`.
#[tauri::command(async)]
pub fn jira_get(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    key: String,
) -> IpcResult<JiraTicketDetail> {
    let result = settings(&app).and_then(|s| state.service.get(&s, key.trim()));
    after(&app, &result);
    result.into()
}
