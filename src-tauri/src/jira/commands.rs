//! The `francois:jira:<verb>` Tauri command surface (contract/jira-tickets.ts): JI-2's
//! `jira_status`, `jira_test`, `jira_list`, `jira_get`, and JI-3's Settings › Jira verbs
//! `jira_settings`, `jira_save_settings`, `jira_projects`, `jira_project_statuses`. Commands never reject for a domain
//! failure — every one resolves an `IpcResult` (§Conventions); Jira being unreachable or signed
//! out is a typed error and nothing else in the app is affected.

use super::acli::AcliClient;
use super::connection::{self, ConnectionCache};
use super::settings as store;
use super::tickets::Service;
use super::{
    load_settings, JiraConnection, JiraEvent, JiraListData, JiraProjectRef, JiraSettings,
    JiraStatusesData, JiraTicketDetail, EVENT_CHANNEL,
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

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    app.path()
        .app_data_dir()
        .map_err(|_| AppError::new(ErrorCode::Internal, "No app data directory."))
}

fn project_ids(app: &AppHandle) -> Vec<String> {
    crate::project::project_roots(app)
        .into_iter()
        .map(|(id, _)| id)
        .collect()
}

/// The saved settings, minus any mapping whose project was deleted since (FR-8).
fn settings(app: &AppHandle) -> Result<JiraSettings, AppError> {
    Ok(store::drop_orphans(
        load_settings(&data_dir(app)?)?,
        &project_ids(app),
    ))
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

/// francois:jira:settings
#[tauri::command(async)]
pub fn jira_settings(app: AppHandle) -> IpcResult<JiraSettings> {
    settings(&app).into()
}

/// francois:jira:saveSettings — `invoke('jira_save_settings', { settings })`. Validates (FR-8–
/// FR-12), writes `jira.json` atomically (FR-7), clears the list cache (JI-2 build note 9) and
/// re-probes the connection (FR-4) unless Jira was just turned off (FR-11b). Returns what was saved.
#[tauri::command(async)]
pub fn jira_save_settings(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    settings: JiraSettings,
) -> IpcResult<JiraSettings> {
    let result = (|| {
        let clean = store::validate(&settings, &project_ids(&app))?;
        store::save_settings(&data_dir(&app)?, &clean)?;
        Ok::<_, AppError>(clean)
    })();
    if let Ok(saved) = &result {
        state.service.cache.clear();
        if saved.enabled {
            let app = app.clone();
            // A burst of blur-saves shares one probe (FR-5).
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
    result.into()
}

/// francois:jira:projects — the Jira projects the user can see (FR-8 *Map a Jira project*).
#[tauri::command(async)]
pub fn jira_projects(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
) -> IpcResult<Vec<JiraProjectRef>> {
    let result = settings(&app).and_then(|s| state.service.projects(&s));
    after(&app, &result);
    result.into()
}

/// francois:jira:projectStatuses — the status names offered to the two write pickers (FR-11).
/// `acli` has no workflow endpoint, so these are the statuses seen on each mapped project's
/// recently updated issues (build note JI-3/1).
#[tauri::command(async)]
pub fn jira_project_statuses(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
) -> IpcResult<JiraStatusesData> {
    let result = settings(&app).and_then(|s| state.service.statuses(&s));
    after(&app, &result);
    result.into()
}

/// JI-4 (FRAN-31): the saved settings (orphans swept) for `jira_start`, which lives on the
/// session side (`session::commands::ticket`) so `jira` never names `session`.
pub fn current_settings(app: &AppHandle) -> Result<JiraSettings, AppError> {
    settings(app)
}

/// FR-18 step 3 / FR-31: the start write, through the app's one client (`writes.rs`).
pub fn start_write(
    app: &AppHandle,
    settings: &JiraSettings,
    issue_id: &str,
    ticked: bool,
) -> super::JiraWriteResult {
    let state = app.state::<Arc<JiraState>>();
    let r = super::writes::start_transition(
        state.service.client.as_ref(),
        settings,
        issue_id,
        ticked,
        now_ms(),
    );
    if let Some(e) = &r.error {
        after::<()>(app, &Err(e.clone()));
    }
    r
}
