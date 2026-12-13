//! The `francois:jira:<verb>` Tauri command surface (contract/jira-tickets.ts): JI-2's
//! `jira_list`, `jira_get`, and JI-3's Settings › Jira verbs `jira_settings`,
//! `jira_save_settings`, `jira_projects`, `jira_project_statuses`. The connections' own verbs are
//! in `connection_commands`. Commands never reject for a domain failure — every one resolves an
//! `IpcResult` (§Conventions); Jira being unreachable or signed out is a typed error and nothing
//! else in the app is affected.
//!
//! A ticket is read and written with the account it is mapped with, found by [`routes`]
//! (jira-multi-account FR-46). FR-25: a path that does not choose its connection yet — cohorte's,
//! until MJ-9 — sees the **first** one only, through [`first_account`].

use super::connection::{now_ms, should_reprobe, Connection};
use super::connection_commands::{
    accounts, after, all, check_connections, find, first, reprobe_all,
};
use super::connections::Connections;
use super::list::{self, ListInput};
use super::route::Routes;
use super::work::{ProposalInput, TicketWork, WorkStore};
use super::work_migration::SessionTicket;
use super::ReportFailedReason;
use super::{
    load_settings, ConnectionSettings, JiraEvent, JiraListData, JiraProjectRef, JiraSettings,
    JiraStatusesData, JiraTicketDetail, TicketIdentity, TicketRef, EVENT_CHANNEL,
};
use super::{settings as store, settings_file};
use crate::ipc::{AppError, ErrorCode, IpcResult};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct JiraState {
    /// jira-multi-account FR-1, FR-5: the saved connections, each with its own client, probe,
    /// gates and list cache. Read by `load_connections` at startup.
    pub(super) connections: Connections,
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

pub(super) fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    app.path()
        .app_config_dir()
        .map_err(|_| AppError::new(ErrorCode::Internal, "No app config directory."))
}

pub(super) fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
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

/// The saved settings, minus any mapping whose project was deleted since (FR-8) or whose
/// connection is gone (jira-multi-account FR-22). `INTERNAL` while the connections cannot be read
/// (its FR-1).
fn settings(app: &AppHandle) -> Result<JiraSettings, AppError> {
    let accounts = accounts(app)?;
    let saved = load_settings(&data_dir(app)?)?.known_to(&accounts.all);
    Ok(store::drop_orphans(saved, &project_ids(app)))
}

/// jira-multi-account FR-25: the first connection, and the settings as they apply to it alone, so
/// no ticket mapped with another account can go through it.
fn first_account(app: &AppHandle) -> Result<(Arc<Connection>, ConnectionSettings), AppError> {
    let conn = first(app)?;
    let settings = settings(app)?.for_connection(&conn.id());
    Ok((conn, settings))
}

/// The way from a ticket to its account, as the settings and the connections are now.
fn routes(app: &AppHandle) -> Result<Routes, AppError> {
    Ok(Routes::new(settings(app)?, &all(app)?))
}

/// FR-6, for a write: the account its error names is asked again who it is.
fn after_write(app: &AppHandle, results: &[super::JiraWriteResult]) {
    let mut asked = Vec::new();
    for e in results.iter().filter_map(|r| r.error.as_ref()) {
        let id = e.detail.as_ref().and_then(|d| d["connectionId"].as_str());
        let Some(id) = id.filter(|id| !asked.contains(id)) else {
            continue;
        };
        asked.push(id);
        if let Ok(conn) = find(app, id) {
            after::<()>(app, &conn, &Err(e.clone()));
        }
    }
}

fn emit_work(app: &AppHandle, work: TicketWork) {
    let _ = app.emit(EVENT_CHANNEL, JiraEvent::WorkUpdate { work });
}

/// francois:jira:list — `JiraListInput { projectId?, connectionId?, jiraProjectKey?, refresh?,
/// jql?, countOnly? }` → one group per mapping in scope (jira-multi-account FR-30), each with its
/// own error. With `jql`, a Settings dry run: counts only, whatever the project scope.
#[tauri::command(async)]
pub fn jira_list(
    app: AppHandle,
    project_id: Option<String>,
    connection_id: Option<String>,
    jira_project_key: Option<String>,
    refresh: Option<bool>,
    jql: Option<String>,
    count_only: Option<bool>,
) -> IpcResult<JiraListData> {
    let input = ListInput {
        project_id,
        connection_id,
        jira_project_key,
        refresh: refresh.unwrap_or(false),
        jql,
        count_only: count_only.unwrap_or(false),
    };
    let run = || {
        let settings = settings(&app)?;
        let connections = all(&app)?;
        let groups = list::run(&list::plan(&settings, &connections, &input)?, &input);
        // FR-6: an account whose query was refused is asked again who it is, once.
        for c in &connections {
            let refused = groups
                .iter()
                .filter(|g| g.connection_id == c.id())
                .filter_map(|g| g.error.clone())
                .find(should_reprobe);
            after::<()>(&app, c, &refused.map_or(Ok(()), Err));
        }
        Ok::<_, AppError>(JiraListData { groups })
    };
    run().into()
}

/// francois:jira:get — `JiraKeyInput { site, key }`.
#[tauri::command(async)]
pub fn jira_get(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    site: String,
    key: String,
) -> IpcResult<JiraTicketDetail> {
    let run = || {
        let routes = routes(&app)?;
        let key = key.trim();
        // No account: `get` says why, with no request.
        let Some(route) = routes.of_ticket(Some(&site), key) else {
            return super::tickets::get(&routes, &site, key);
        };
        let conn = find(&app, &route.connection.id)?;
        let result = conn
            .service
            .get(&routes, &site, key)
            .map_err(|e| match e.code {
                // What Jira sent lacks a field the detail needs: this account's answer too (FR-9).
                ErrorCode::JiraOutputInvalid => conn.named(e),
                _ => e,
            });
        after(&app, &conn, &result);
        result
    };
    let result = run();
    // FR-26: Jira's current criteria re-align a recorded ticket's checks (by text). This is the
    // only way the criteria reach the record — `jira_start` makes no Jira call (FR-18).
    if let (Ok(detail), Ok(dir)) = (&result, data_dir(&app)) {
        let ticket = TicketIdentity::new(Some(&detail.summary.site), &detail.summary.id);
        if let Some(work) = state.work.align(&dir, &ticket, &detail.criteria) {
            emit_work(&app, work);
        }
    }
    result.into()
}

/// francois:jira:setCriterion — `SetCriterionInput { site?, ticketId, index, checked }`. The only
/// way a criterion is ticked (FR-26): a user click.
#[tauri::command(async)]
pub fn jira_set_criterion(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
    site: Option<String>,
    ticket_id: String,
    index: usize,
    checked: bool,
) -> IpcResult<TicketWork> {
    let ticket = TicketIdentity { site, ticket_id };
    let result = check_connections(&app)
        .and_then(|()| data_dir(&app))
        .and_then(|dir| state.work.set_criterion(&dir, &ticket, index, checked));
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
/// FR-12), writes `jira.json` atomically (FR-7) and clears the list caches (JI-2 build note 9). A
/// save touches no credential, so the connections are re-probed only when Jira was just turned
/// back on (jira-multi-account FR-6). Returns what was saved.
#[tauri::command(async)]
pub fn jira_save_settings(app: AppHandle, settings: JiraSettings) -> IpcResult<JiraSettings> {
    let result = (|| {
        let accounts = accounts(&app)?;
        let dir = data_dir(&app)?;
        let before = load_settings(&dir)?;
        let clean = store::validate(&settings, &before, &project_ids(&app), &accounts)?;
        settings_file::save_settings(&dir, &clean, &accounts)?;
        for c in all(&app)? {
            c.service.cache.clear();
        }
        if clean.enabled && !before.enabled {
            reprobe_all(&app);
        }
        Ok::<_, AppError>(clean)
    })();
    result.into()
}

/// francois:jira:projects — `JiraConnectionInput { connectionId }`: the Jira projects this account
/// can see (FR-8 *Map a Jira project*).
#[tauri::command(async)]
pub fn jira_projects(app: AppHandle, connection_id: String) -> IpcResult<Vec<JiraProjectRef>> {
    let conn = match find(&app, &connection_id) {
        Ok(c) => c,
        Err(e) => return e.into(),
    };
    let result =
        settings(&app).and_then(|s| conn.service.projects(&s.for_connection(&connection_id)));
    after(&app, &conn, &result);
    result.into()
}

/// francois:jira:projectStatuses — `JiraConnectionInput { connectionId }`: the status names offered
/// to its two write pickers (FR-11), over the projects mapped with it. The client has no workflow
/// read, so these are the statuses seen on each one's recently updated issues (build note JI-3/1).
#[tauri::command(async)]
pub fn jira_project_statuses(app: AppHandle, connection_id: String) -> IpcResult<JiraStatusesData> {
    let conn = match find(&app, &connection_id) {
        Ok(c) => c,
        Err(e) => return e.into(),
    };
    let result =
        settings(&app).and_then(|s| conn.service.statuses(&s.for_connection(&connection_id)));
    after(&app, &conn, &result);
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
    check_connections(&app)
        .map(|()| cohorte_settings(&app))
        .into()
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
    check_connections(&app)
        .and_then(|()| data_dir(&app))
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
    key: String,
    root: String,
    name: Option<String>,
) -> IpcResult<super::bridge::CohorteDraftData> {
    use super::bridge;
    let (conn, settings) = match first_account(&app) {
        Ok(a) => a,
        Err(e) => return e.into(),
    };
    let result = (|| {
        let key = key.trim();
        super::link::check_fileable(key)?;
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
        let issue = conn.service.client.issue(key)?;
        let mut src = bridge::DraftSource::from_issue(&issue, &settings.criteria_source);
        src.key = key.to_string();
        let name = name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(issue.summary.as_str());
        bridge::draft(&src, name)
    })();
    after(&app, &conn, &result);
    result.into()
}

/// JI-4 (FRAN-31): the saved settings (orphans swept) for `jira_start`, which lives on the
/// session side (`session::commands::ticket`) so `jira` never names `session`. As they apply to
/// the ticket `key` of `site`: those of its account, with nothing mapped when it has none
/// (jira-multi-account FR-46).
pub fn settings_for_ticket(
    app: &AppHandle,
    site: Option<&str>,
    key: &str,
) -> Result<ConnectionSettings, AppError> {
    Ok(routes(app)?.settings_for(site, key))
}

/// FR-18 step 3 / FR-31: the start write, with the ticket's account (`writes.rs`).
///
/// jira-cohorte-bridge FR-10: a ticket cohorte drives gets `skipped / cohorte` instead.
pub fn start_write(app: &AppHandle, ticket: &TicketRef, ticked: bool) -> super::JiraWriteResult {
    // Asked again: the account may be gone since the start was validated.
    let routes = match routes(app) {
        Ok(r) => r,
        Err(e) => return super::writes::start_failed(e, now_ms()),
    };
    if ticked {
        let settings = routes.settings_for(ticket.site.as_deref(), &ticket.key);
        match super::bridge::driven_by_cohorte(app, &settings, &ticket.key) {
            Ok(Some(_)) => return super::writes::start_skipped_for_cohorte(now_ms()),
            Ok(None) => {}
            Err(e) => return super::writes::start_failed(e, now_ms()),
        }
    }
    let target = super::writes::Target::of(ticket);
    let r = super::writes::start_transition(&routes, &target, ticked, now_ms());
    after_write(app, std::slice::from_ref(&r));
    r
}

// ---------- the work record, for the session side (`session::commands::ticket`) ----------

fn work_store(app: &AppHandle) -> Result<(Arc<JiraState>, std::path::PathBuf), AppError> {
    Ok((
        app.state::<Arc<JiraState>>().inner().clone(),
        data_dir(app)?,
    ))
}

/// jira-multi-account FR-18, once at startup, after the sessions are loaded: `sessions` says
/// which site each ticket is on, oldest first. A failure leaves the file for the next start.
pub fn migrate_work(app: &AppHandle, sessions: &[SessionTicket]) {
    let (Ok((state, dir)), Ok(config)) = (work_store(app), config_dir(app)) else {
        return;
    };
    let old_site = super::import::old_site(&config);
    let _ = state.work.migrate(&dir, sessions, old_site.as_deref());
}

/// FR-20: the record for `ticket`, created if needed, its sessions set to `session_ids`
/// (oldest first). Emits `work.update` when it changed.
pub fn work_ensure(
    app: &AppHandle,
    ticket: &TicketIdentity,
    key: &str,
    session_ids: &[String],
) -> Result<TicketWork, AppError> {
    let (state, dir) = work_store(app)?;
    let before = state.work.get(&dir, ticket);
    let work = state.work.ensure(&dir, ticket, key, session_ids)?;
    if before.as_ref() != Some(&work) {
        emit_work(app, work.clone());
    }
    Ok(work)
}

/// FR-20: a session was removed; the record goes with its last session.
pub fn work_session_removed(app: &AppHandle, ticket: &TicketIdentity, session_id: &str) {
    if let Ok((state, dir)) = work_store(app) {
        if let Some(work) = state.work.session_removed(&dir, ticket, session_id) {
            emit_work(app, work);
        }
    }
}

/// FR-27: the report turn for a recorded ticket, and how many criteria it numbers. `None` when
/// there is no record, or no known criteria (they arrive with the Ticket tab's `jira_get`) and
/// the turn is not a hand-back draft (FR-37 asks for the draft alone then).
pub fn report_prompt(
    app: &AppHandle,
    ticket: &TicketIdentity,
    hand_back: bool,
) -> Option<(String, usize)> {
    let (state, dir) = work_store(app).ok()?;
    let work = state.work.get(&dir, ticket)?;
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
    ticket: &TicketIdentity,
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
                ticket: ticket.clone(),
                reason,
            },
        );
    };
    let Some(len) = state.work.get(&dir, ticket).map(|w| w.criteria.len()) else {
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
        .propose(&dir, ticket, session_id, &proposals, now_ms())
    else {
        return failed(ReportFailedReason::NoBlock);
    };
    let _ = app.emit(
        EVENT_CHANNEL,
        JiraEvent::Report {
            session_id: session_id.to_string(),
            ticket: ticket.clone(),
            proposals,
            hand_back_draft,
        },
    );
    emit_work(app, work);
}

/// FR-36 lines 2–4 (JI-8): the hand-back writes, with the ticket's account (`writes.rs`).
/// Validated first — a bad line is `INVALID_INPUT { field }` and nothing is written.
pub fn hand_back_writes(
    app: &AppHandle,
    ticket: &TicketRef,
    lines: &super::writes::HandBackLines,
) -> Result<Vec<super::JiraWriteResult>, AppError> {
    super::writes::validate(lines)?;
    let settings = routes(app)?.settings_for(ticket.site.as_deref(), &ticket.key);
    // jira-cohorte-bridge FR-10: while cohorte drives the ticket, Francois's own hand-back writes
    // are off (the mirror, JI-10, is its only Jira writer).
    if super::bridge::driven_by_cohorte(app, &settings, &ticket.key)?.is_some() {
        return Ok(super::writes::hand_back_skipped_for_cohorte(
            lines,
            now_ms(),
        ));
    }
    let target = super::writes::Target::of(ticket);
    let out = super::writes::hand_back(&|| routes(app), &target, lines, now_ms());
    after_write(app, &out);
    // FR-20: the results join the ticket's record (`lastWrites`), which the roster's
    // *Handed back* line reads.
    if let Ok((state, dir)) = work_store(app) {
        if let Some(work) = state.work.record_writes(&dir, &ticket.identity(), &out) {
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
    settings: &ConnectionSettings,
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
    let Ok((conn, settings)) = first_account(app) else {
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
            conn.service.client.as_ref(),
            &settings,
            &bridge,
            &links,
            memory,
            now_ms(),
        )
    });
    let site = conn.site();
    let mut pending = false;
    for o in outcomes {
        pending |= o.pending;
        if let Some(e) = o.writes.iter().find_map(|r| r.error.as_ref()) {
            after::<()>(app, &conn, &Err(e.clone()));
        }
        if site.is_empty() {
            continue; // no account: nothing says whose ticket it is
        }
        let known = || state.work.id_for_key(&dir, &site, &o.key);
        let Some(ticket_id) = o.ticket_id.or_else(known) else {
            continue; // Jira never answered for it and no session carries it: nothing to show
        };
        let ticket = TicketIdentity::new(Some(&site), &ticket_id);
        if let Some(work) = state
            .work
            .record_mirror_writes(&dir, &ticket, &o.key, &o.writes)
        {
            emit_work(app, work);
        }
        let _ = app.emit(
            EVENT_CHANNEL,
            JiraEvent::Mirror {
                ticket,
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
fn cp4_watched(
    app: &AppHandle,
    settings: &ConnectionSettings,
    site: &str,
) -> Vec<super::cp4::Watched> {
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
        for w in super::cp4::watched_in(view, keys, site) {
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
    let Ok((conn, settings)) = first_account(app) else {
        return;
    };
    let bridge = cohorte_settings(app);
    let on = super::cp4::watch_on(settings.enabled, &bridge);
    let watched = if on {
        cp4_watched(app, &settings, &conn.site())
    } else {
        Vec::new()
    };
    let state = app.state::<Arc<JiraState>>();
    let changed = {
        let mut watch = state.cp4.lock().unwrap_or_else(|p| p.into_inner());
        let changed = super::cp4::pass_gated(
            &mut watch,
            conn.service.client.as_ref(),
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
                ticket: TicketIdentity::new(Some(&s.site), &s.ticket_id),
                key: s.key,
                other_move: s.other_move,
            },
        );
    }
}

/// `francois:jira:cp4Proposals` — the watch's current readings (memory only, FR-20): a held
/// proposal or a *moved by someone else* note per linked ticket in `acceptance`.
#[tauri::command(async)]
pub fn jira_cp4_proposals(
    app: AppHandle,
    state: State<'_, Arc<JiraState>>,
) -> IpcResult<Vec<super::cp4::Cp4State>> {
    let held = || {
        state
            .cp4_states
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };
    check_connections(&app).map(|()| held()).into()
}
