//! The `francois:jira:<verb>` Tauri command surface (contract/jira-tickets.ts): JI-2's
//! `jira_status`, `jira_test`, `jira_list`, `jira_get`, and JI-3's Settings › Jira verbs
//! `jira_settings`, `jira_save_settings`, `jira_projects`, `jira_project_statuses`, and FRAN-29
//! L8's `jira_connect` / `jira_disconnect` (FR-3b). Commands never reject for a domain
//! failure — every one resolves an `IpcResult` (§Conventions); Jira being unreachable or signed
//! out is a typed error and nothing else in the app is affected.

use super::connection::{self, ConnectionCache};
use super::credentials::{self, CredentialSlot, SavedMeta};
use super::rest::{RestClient, UreqHttp};

use super::settings as store;
use super::tickets::Service;
use super::work::{ProposalInput, TicketWork, WorkStore};
use super::ReportFailedReason;
use super::{
    load_settings, JiraConnectInput, JiraConnection, JiraEvent, JiraListData, JiraProjectRef,
    JiraSettings, JiraStatusesData, JiraTicketDetail, EVENT_CHANNEL,
};
use crate::ipc::{AppError, ErrorCode, IpcResult};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct JiraState {
    service: Service,
    connection: ConnectionCache,
    /// FR-3b: what `RestClient` signs with; loaded by [`load_credentials`] at startup, replaced by
    /// `jira_connect` / `jira_disconnect`.
    creds: Arc<CredentialSlot>,
    /// FR-20: `jira-work.json`, loaded on first use.
    work: WorkStore,
}

impl Default for JiraState {
    fn default() -> Self {
        let creds = Arc::new(CredentialSlot::default());
        JiraState {
            service: Service::new(Box::new(RestClient::new(
                Box::new(UreqHttp::default()),
                creds.clone(),
            ))),
            connection: ConnectionCache::default(),
            creds,
            work: WorkStore::default(),
        }
    }
}

impl JiraState {
    fn meta(&self) -> Option<SavedMeta> {
        self.creds.meta()
    }
}

fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    app.path()
        .app_config_dir()
        .map_err(|_| AppError::new(ErrorCode::Internal, "No app config directory."))
}

/// FR-3b: reads the saved connection into the client (`.setup()`, before any command runs). A
/// small file read; nothing is sent to Jira here.
pub fn load_credentials(app: &AppHandle) {
    if let Ok(dir) = config_dir(app) {
        let (creds, meta) = credentials::load(&dir);
        app.state::<Arc<JiraState>>().creds.set(creds, meta);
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

fn emit_work(app: &AppHandle, work: TicketWork) {
    let _ = app.emit(EVENT_CHANNEL, JiraEvent::WorkUpdate { work });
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
                if let Some(c) = state.connection.reprobe_if_idle(
                    state.service.client.as_ref(),
                    state.meta().as_ref(),
                    now_ms(),
                ) {
                    emit_connection(&app, &c);
                }
            });
        }
    }
}

/// francois:jira:status
#[tauri::command(async)]
pub fn jira_status(state: State<'_, Arc<JiraState>>) -> IpcResult<JiraConnection> {
    Ok::<_, AppError>(state.connection.get_or_probe(
        state.service.client.as_ref(),
        state.meta().as_ref(),
        now_ms(),
    ))
    .into()
}

/// francois:jira:test — re-probe.
#[tauri::command(async)]
pub fn jira_test(app: AppHandle, state: State<'_, Arc<JiraState>>) -> IpcResult<JiraConnection> {
    let c = state.connection.probe(
        state.service.client.as_ref(),
        state.meta().as_ref(),
        now_ms(),
    );
    emit_connection(&app, &c);
    Ok::<_, AppError>(c).into()
}

/// francois:jira:connect — `JiraConnectInput { site, email, token }` (FR-3b). Validates, probes
/// `GET /myself` with the candidate credentials, and saves only if Jira accepted them; on any
/// error the saved connection is left as it was. The token is never returned or emitted.
#[tauri::command(async)]
pub fn jira_connect(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    input: JiraConnectInput,
) -> IpcResult<JiraConnection> {
    let result = config_dir(&app).and_then(|dir| {
        connection::connect(
            &UreqHttp::default(),
            &state.creds,
            &state.connection,
            &dir,
            input,
            now_ms(),
        )
    });
    if let Ok(c) = &result {
        state.service.cache.clear();
        emit_connection(&app, c);
    }
    result.into()
}

/// francois:jira:disconnect — forgets the token (FR-3b, FR-11b); site and email stay to prefill
/// a reconnect. Mappings and options are untouched.
#[tauri::command(async)]
pub fn jira_disconnect(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
) -> IpcResult<JiraConnection> {
    let result = config_dir(&app)
        .and_then(|dir| connection::disconnect(&state.creds, &state.connection, &dir, now_ms()));
    if let Ok(c) = &result {
        state.service.cache.clear();
        emit_connection(&app, c);
    }
    result.into()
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
    // FR-26: Jira's current criteria re-align a recorded ticket's checks (by text). This is the
    // only way the criteria reach the record — `jira_start` makes no Jira call (FR-18).
    if let (Ok(detail), Ok(dir)) = (&result, data_dir(&app)) {
        if let Some(work) = state.work.align(&dir, &detail.summary.id, &detail.criteria) {
            emit_work(&app, work);
        }
    }
    result.into()
}

/// francois:jira:setCriterion — `SetCriterionInput { ticketId, index, checked }`. The only way a
/// criterion is ticked (FR-26): a user click.
#[tauri::command(async)]
pub fn jira_set_criterion(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    ticket_id: String,
    index: usize,
    checked: bool,
) -> IpcResult<TicketWork> {
    let result =
        data_dir(&app).and_then(|dir| state.work.set_criterion(&dir, &ticket_id, index, checked));
    if let Ok(work) = &result {
        emit_work(&app, work.clone());
    }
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
                if let Some(c) = state.connection.reprobe_if_idle(
                    state.service.client.as_ref(),
                    state.meta().as_ref(),
                    now_ms(),
                ) {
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
/// The client has no workflow read, so these are the statuses seen on each mapped project's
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

// ---------- the work record, for the session side (`session::commands::ticket`) ----------

fn work_store(app: &AppHandle) -> Result<(Arc<JiraState>, std::path::PathBuf), AppError> {
    Ok((
        app.state::<Arc<JiraState>>().inner().clone(),
        data_dir(app)?,
    ))
}

/// FR-20: the record for `ticket_id`, created if needed, its sessions set to `session_ids`
/// (oldest first). Emits `work.update` when it changed.
pub fn work_ensure(
    app: &AppHandle,
    ticket_id: &str,
    key: &str,
    session_ids: &[String],
) -> Result<TicketWork, AppError> {
    let (state, dir) = work_store(app)?;
    let before = state.work.get(&dir, ticket_id);
    let work = state.work.ensure(&dir, ticket_id, key, session_ids)?;
    if before.as_ref() != Some(&work) {
        emit_work(app, work.clone());
    }
    Ok(work)
}

/// FR-20: a session was removed; the record goes with its last session.
pub fn work_session_removed(app: &AppHandle, ticket_id: &str, session_id: &str) {
    if let Ok((state, dir)) = work_store(app) {
        if let Some(work) = state.work.session_removed(&dir, ticket_id, session_id) {
            emit_work(app, work);
        }
    }
}

/// FR-27: the report turn for a recorded ticket, and how many criteria it numbers. `None` when
/// there is no record, or no known criteria (they arrive with the Ticket tab's `jira_get`) and
/// the turn is not a hand-back draft (FR-37 asks for the draft alone then).
pub fn report_prompt(app: &AppHandle, ticket_id: &str, hand_back: bool) -> Option<(String, usize)> {
    let (state, dir) = work_store(app).ok()?;
    let work = state.work.get(&dir, ticket_id)?;
    let texts: Vec<String> = work.criteria.iter().map(|c| c.text.clone()).collect();
    if hand_back {
        return Some((
            super::report::prompt_with_hand_back(&work.key, &texts),
            texts.len(),
        ));
    }
    if texts.is_empty() {
        return None;
    }
    Some((super::report::prompt(&work.key, &texts), texts.len()))
}

/// FR-27: the final assistant text of a report turn arrived. Parses it, records the proposals
/// (never a tick) and emits `report` + `work.update`, or `report.failed`. A hand-back request
/// (FR-37) also carries the draft on `report.handBackDraft`.
pub fn report_arrived(
    app: &AppHandle,
    ticket_id: &str,
    session_id: &str,
    text: Option<&str>,
    hand_back: bool,
) {
    let Ok((state, dir)) = work_store(app) else {
        return;
    };
    let failed = |reason| {
        let _ = app.emit(
            EVENT_CHANNEL,
            JiraEvent::ReportFailed {
                session_id: session_id.to_string(),
                ticket_id: ticket_id.to_string(),
                reason,
            },
        );
    };
    let Some(len) = state.work.get(&dir, ticket_id).map(|w| w.criteria.len()) else {
        return failed(ReportFailedReason::NoBlock);
    };
    let (proposals, hand_back_draft): (Vec<ProposalInput>, Option<String>) =
        match super::report::settle(text, len, hand_back) {
            Ok(v) => v,
            Err(super::report::ReportFailure::Malformed) => {
                return failed(ReportFailedReason::Malformed)
            }
            Err(super::report::ReportFailure::NoBlock) => {
                return failed(ReportFailedReason::NoBlock)
            }
        };
    let Ok(work) = state
        .work
        .propose(&dir, ticket_id, session_id, &proposals, now_ms())
    else {
        return failed(ReportFailedReason::NoBlock);
    };
    let _ = app.emit(
        EVENT_CHANNEL,
        JiraEvent::Report {
            session_id: session_id.to_string(),
            ticket_id: ticket_id.to_string(),
            proposals,
            hand_back_draft,
        },
    );
    emit_work(app, work);
}

/// FR-36 lines 2–4 (JI-8): the hand-back writes, through the app's one client (`writes.rs`).
/// Validated first — a bad line is `INVALID_INPUT { field }` and nothing is written.
pub fn hand_back_writes(
    app: &AppHandle,
    issue_id: &str,
    issue_key: &str,
    lines: &super::writes::HandBackLines,
) -> Result<Vec<super::JiraWriteResult>, AppError> {
    super::writes::validate(lines)?;
    let settings = settings(app)?;
    let state = app.state::<Arc<JiraState>>();
    let target = super::writes::Target {
        issue_id,
        issue_key,
    };
    let out = super::writes::hand_back(
        state.service.client.as_ref(),
        &settings,
        &target,
        lines,
        now_ms(),
    );
    if let Some(e) = out.iter().find_map(|r| r.error.as_ref()) {
        after::<()>(app, &Err(e.clone()));
    }
    // FR-20: the results join the ticket's record (`lastWrites`), which the roster's
    // *Handed back* line reads.
    if let Ok((state, dir)) = work_store(app) {
        if let Some(work) = state.work.record_writes(&dir, issue_id, &out) {
            emit_work(app, work);
        }
    }
    Ok(out)
}
