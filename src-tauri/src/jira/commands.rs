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
    /// jira-cohorte-bridge FR-16 (JI-10): `jira-bridge.json`, loaded on first use.
    mirror: super::mirror::MemoryStore,
    /// jira-cohorte-bridge FR-20 (JI-11): the CP4 watch, memory only.
    cp4: std::sync::Mutex<super::cp4::Watch>,
    /// The watch's readings as of its last pass — what `jira_cp4_proposals` answers, so the
    /// command never waits on a pass's Jira reads.
    cp4_states: std::sync::Mutex<Vec<super::cp4::Cp4State>>,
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
            mirror: super::mirror::MemoryStore::default(),
            cp4: std::sync::Mutex::default(),
            cp4_states: std::sync::Mutex::default(),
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

/// francois:jira:list — `JiraListInput { jql?, countOnly?, refresh?, projectId? }`.
/// A Settings dry run (`jql` given) covers every mapping, whatever the project scope.
#[tauri::command(async)]
pub fn jira_list(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    jql: Option<String>,
    count_only: Option<bool>,
    refresh: Option<bool>,
    project_id: Option<String>,
) -> IpcResult<JiraListData> {
    if refresh == Some(true) {
        state.service.cache.clear();
    }
    let result = settings(&app).and_then(|s| {
        let s = match &project_id {
            Some(p) if jql.is_none() => s.scoped_to(p),
            _ => s,
        };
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

/// jira-cohorte-bridge (JI-9): `jira.json` › `cohorte`, defaults when absent (FR-22/FR-23).
pub fn cohorte_settings(app: &AppHandle) -> super::bridge::JiraCohorteSettings {
    data_dir(app)
        .map(|d| super::bridge::load_cohorte_settings(&d))
        .unwrap_or_default()
}

/// francois:jira:cohorteSettings — `void` → `JiraCohorteSettings` (jira-cohorte-bridge FR-22/FR-23).
/// Read from disk on every call — the next layers' accessors run on this value.
#[tauri::command(async)]
pub fn jira_cohorte_settings(app: AppHandle) -> IpcResult<super::bridge::JiraCohorteSettings> {
    Ok::<_, AppError>(cohorte_settings(&app)).into()
}

/// francois:jira:saveCohorteSettings — `invoke('jira_save_cohorte_settings', { settings })`
/// (jira-cohorte-bridge FR-21–FR-23, JI-12). Validates and writes `jira.json` › `cohorte` only:
/// no Jira call, no event, no mirror memory — a new table applies from the next stage change.
/// Returns what was saved. Errors: `INVALID_INPUT { field: 'stages' }`, `INTERNAL`.
#[tauri::command(async)]
pub fn jira_save_cohorte_settings(
    app: AppHandle,
    settings: super::bridge::JiraCohorteSettings,
) -> IpcResult<super::bridge::JiraCohorteSettings> {
    data_dir(&app)
        .and_then(|dir| super::bridge_settings::save_cohorte_settings(&dir, &settings))
        .into()
}

/// francois:jira:cohorteDraft — `CohorteDraftInput { key, root, name? }` → `CohorteDraftData`
/// (jira-cohorte-bridge FR-7/FR-8). Reads the issue once; writes nothing anywhere. Refuses a
/// ticket cohorte already drives (`JIRA_COHORTE_ALREADY_FILED`, FR-7) and a root that is not the
/// mapped project's detected cohorte root.
#[tauri::command(async)]
pub fn jira_cohorte_draft(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    key: String,
    root: String,
    name: Option<String>,
) -> IpcResult<super::bridge::CohorteDraftData> {
    use super::bridge;
    let result = (|| {
        let key = key.trim();
        super::link::check_fileable(key)?;
        let settings = settings(&app)?;
        if !settings.enabled {
            return Err(super::tickets::not_enabled());
        }
        if settings.project_for(super::project_of(key)).is_none() {
            return Err(AppError::with_detail(
                ErrorCode::JiraProjectNotMapped,
                "This Jira project is not mapped in Settings › Jira.",
                serde_json::json!({ "projectKey": super::project_of(key) }),
            ));
        }
        let cohorte = app.state::<crate::cohorte::CohorteState>();
        let view = bridge::bridge_root(
            &settings,
            &cohorte_settings(&app),
            key,
            |id| crate::project::name_and_root(&app, id).ok().map(|(_, r)| r),
            |dir| crate::cohorte::view_for_dir(&cohorte, dir),
        )
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::CohorteNotDetected,
                "cohorte 4.2 or later is not detected for this ticket's project.",
            )
        })?;
        if !crate::cohorte::same_root(&view.root, &root) {
            return Err(AppError::with_detail(
                ErrorCode::InvalidInput,
                "That is not this project's cohorte root.",
                serde_json::json!({ "field": "root" }),
            ));
        }
        if let Some(link) = bridge::drive_in(key, &view)? {
            return Err(bridge::already_filed(&link));
        }
        let issue = state.service.client.issue(key)?;
        let mut src = bridge::DraftSource::from_issue(&issue, &settings.criteria_source);
        src.key = key.to_string();
        let name = name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(issue.summary.as_str());
        bridge::draft(&src, name)
    })();
    after(&app, &result);
    result.into()
}

/// JI-4 (FRAN-31): the saved settings (orphans swept) for `jira_start`, which lives on the
/// session side (`session::commands::ticket`) so `jira` never names `session`.
pub fn current_settings(app: &AppHandle) -> Result<JiraSettings, AppError> {
    settings(app)
}

/// FR-18 step 3 / FR-31: the start write, through the app's one client (`writes.rs`).
///
/// jira-cohorte-bridge FR-10: a ticket cohorte drives gets `skipped / cohorte` instead.
pub fn start_write(
    app: &AppHandle,
    settings: &JiraSettings,
    issue_id: &str,
    issue_key: &str,
    ticked: bool,
) -> super::JiraWriteResult {
    if ticked {
        match super::bridge::driven_by_cohorte(app, settings, issue_key) {
            Ok(Some(_)) => return super::writes::start_skipped_for_cohorte(now_ms()),
            Ok(None) => {}
            Err(e) => return super::writes::start_failed(e, now_ms()),
        }
    }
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
    // jira-cohorte-bridge FR-10: while cohorte drives the ticket, Francois's own hand-back writes
    // are off (the mirror, JI-10, is its only Jira writer).
    if super::bridge::driven_by_cohorte(app, &settings, issue_key)?.is_some() {
        return Ok(super::writes::hand_back_skipped_for_cohorte(
            lines,
            now_ms(),
        ));
    }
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

// ---------- jira-cohorte-bridge JI-10 (FRAN-37): the mirror's pass over one root ----------

/// The Jira project keys mapped to a Francois project whose detected cohorte root is `root`
/// (FR-1 / FR-4: unmapped projects are never tested).
fn mapped_keys_for_root(
    app: &AppHandle,
    settings: &JiraSettings,
    root: &str,
) -> (Vec<String>, Option<crate::cohorte::RootView>) {
    let Some(state) = app.try_state::<crate::cohorte::CohorteState>() else {
        return (Vec::new(), None);
    };
    let mut view = None;
    let mut keys = Vec::new();
    for m in &settings.mappings {
        let Ok((_, dir)) = crate::project::name_and_root(app, &m.project_id) else {
            continue;
        };
        let Some(v) = crate::cohorte::view_for_dir(&state, &dir) else {
            continue;
        };
        if crate::cohorte::same_root(&v.root, root) {
            keys.push(m.jira_project_key.clone());
            view = Some(v);
        }
    }
    (keys, view)
}

/// FR-11–FR-18 for one root, on the mirror's thread: links derived from the kept documents, one
/// [`super::mirror::reconcile`] pass, results into each ticket's `lastWrites` + a `mirror` event.
/// Returns whether a change is still queued (a write failed — replayed later).
pub(super) fn mirror_root(app: &AppHandle, root: &str) -> bool {
    use super::mirror;
    let Ok(settings) = settings(app) else {
        return false;
    };
    let bridge = cohorte_settings(app);
    if !mirror::mirror_on(&settings, &bridge) {
        return false;
    }
    let (keys, view) = mapped_keys_for_root(app, &settings, root);
    let Some(view) = view else {
        return false;
    };
    let links = mirror::linked_tickets(&view, &keys);
    if links.is_empty() {
        return false;
    }
    let Ok((state, dir)) = work_store(app) else {
        return false;
    };
    let outcomes = state.mirror.with(&dir, |memory| {
        mirror::reconcile(
            state.service.client.as_ref(),
            &settings,
            &bridge,
            &links,
            memory,
            now_ms(),
        )
    });
    let mut pending = false;
    for o in outcomes {
        pending |= o.pending;
        if let Some(e) = o.writes.iter().find_map(|r| r.error.as_ref()) {
            after::<()>(app, &Err(e.clone()));
        }
        let Some(ticket_id) = o.ticket_id.or_else(|| state.work.id_for_key(&dir, &o.key)) else {
            continue; // Jira never answered for it and no session carries it: nothing to show
        };
        if let Some(work) = state
            .work
            .record_mirror_writes(&dir, &ticket_id, &o.key, &o.writes)
        {
            emit_work(app, work);
        }
        let _ = app.emit(
            EVENT_CHANNEL,
            JiraEvent::Mirror {
                ticket_id,
                group: o.group,
                writes: o.writes,
            },
        );
    }
    pending
}

// ---------- jira-cohorte-bridge JI-11 (FRAN-38): the CP4 watch ----------

/// Every linked ticket in `acceptance` across the mapped projects whose cohorte root is detected
/// and kept (FR-1 / FR-4: unmapped projects are never tested). Reads cohorte's kept documents only.
fn cp4_watched(app: &AppHandle, settings: &JiraSettings) -> Vec<super::cp4::Watched> {
    let Some(state) = app.try_state::<crate::cohorte::CohorteState>() else {
        return Vec::new();
    };
    // root → (its view, the Jira project keys mapped to it)
    let mut roots: Vec<(crate::cohorte::RootView, Vec<String>)> = Vec::new();
    for m in &settings.mappings {
        let Ok((_, dir)) = crate::project::name_and_root(app, &m.project_id) else {
            continue;
        };
        let Some(view) = crate::cohorte::view_for_dir(&state, &dir) else {
            continue;
        };
        match roots
            .iter_mut()
            .find(|(v, _)| crate::cohorte::same_root(&v.root, &view.root))
        {
            Some((_, keys)) => keys.push(m.jira_project_key.clone()),
            None => roots.push((view, vec![m.jira_project_key.clone()])),
        }
    }
    let mut out: Vec<super::cp4::Watched> = Vec::new();
    for (view, keys) in &roots {
        for w in super::cp4::watched_in(view, keys) {
            if !out.iter().any(|o| o.key == w.key) {
                out.push(w);
            }
        }
    }
    out
}

/// FR-20 / FR-20b: one pass of the CP4 watch on its own thread — reads only, then one
/// `cp4.proposal` event per changed reading. Nothing here runs cohorte or writes Jira.
pub(super) fn cp4_tick(app: &AppHandle, hidden: bool) {
    let Ok(settings) = settings(app) else {
        return;
    };
    let bridge = cohorte_settings(app);
    let on = super::cp4::watch_on(settings.enabled, &bridge);
    let watched = if on {
        cp4_watched(app, &settings)
    } else {
        Vec::new()
    };
    let state = app.state::<Arc<JiraState>>();
    let changed = {
        let mut watch = state.cp4.lock().unwrap_or_else(|p| p.into_inner());
        let changed = super::cp4::pass_gated(
            &mut watch,
            state.service.client.as_ref(),
            &watched,
            &bridge,
            settings.enabled,
            now_ms(),
            hidden,
        );
        *state.cp4_states.lock().unwrap_or_else(|p| p.into_inner()) = watch.states();
        changed
    };
    for s in changed {
        let _ = app.emit(
            EVENT_CHANNEL,
            JiraEvent::Cp4Proposal {
                proposal: s.proposal,
                ticket_id: s.ticket_id,
                key: s.key,
                other_move: s.other_move,
            },
        );
    }
}

/// `francois:jira:cp4Proposals` — the watch's current readings (memory only, FR-20): a held
/// proposal or a *moved by someone else* note per linked ticket in `acceptance`.
#[tauri::command]
pub fn jira_cp4_proposals(
    state: State<'_, Arc<JiraState>>,
) -> IpcResult<Vec<super::cp4::Cp4State>> {
    Ok::<_, AppError>(
        state
            .cp4_states
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone(),
    )
    .into()
}
