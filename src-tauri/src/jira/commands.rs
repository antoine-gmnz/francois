//! The `francois:jira:<verb>` Tauri command surface (contract/jira-tickets.ts): JI-2's
//! `jira_list`, `jira_get`, and JI-3's Settings › Jira verbs `jira_settings`,
//! `jira_save_settings`, `jira_projects`, `jira_project_statuses`. The connections' own verbs are
//! in `connection_commands`. Commands never reject for a domain failure — every one resolves an
//! `IpcResult` (§Conventions); Jira being unreachable or signed out is a typed error and nothing
//! else in the app is affected.
//!
//! A ticket is read and written with the account it is mapped with, found by [`routes`]
//! (jira-multi-account FR-46); cohorte's paths ask [`roots`] too, since a cohorte id does not say
//! whose ticket it names (its FR-49).

use super::bridge::JiraCohorteSettings;
use super::connection::{now_ms, should_reprobe};
use super::connection_commands::{accounts, after, all, check_connections, find, reprobe_all};
use super::connections::Connections;
use super::epic::{self, EpicsInput, JiraEpicDetail, JiraEpicsData};
use super::list::{self, ListInput};
use super::roots::{self, CohorteRoot, Drive};
use super::route::{not_mapped, Routes};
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
    /// jira-multi-account FR-51: the connections the mirror leaves alone for now.
    mirror_resting: std::sync::Mutex<super::mirror::Resting>,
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

/// The way from a ticket to its account, as the settings and the connections are now.
fn routes(app: &AppHandle) -> Result<Routes, AppError> {
    Ok(Routes::new(settings(app)?, &all(app)?))
}

/// jira-multi-account FR-49: the cohorte roots the projects are mapped into. Reads cohorte's kept
/// documents only: no spawn, no Jira call.
fn roots(app: &AppHandle, routes: &Routes) -> Vec<CohorteRoot> {
    let Some(state) = app.try_state::<crate::cohorte::CohorteState>() else {
        return Vec::new();
    };
    roots::cohorte_roots(
        routes.settings(),
        routes.connections(),
        |id| crate::project::name_and_root(app, id).ok().map(|(_, r)| r),
        |dir| crate::cohorte::view_for_dir(&state, dir),
    )
}

/// Whether cohorte drives this ticket (jira-cohorte-bridge FR-10).
fn drive(app: &AppHandle, routes: &Routes, ticket: &TicketRef) -> Result<Drive, AppError> {
    let site = ticket.site.as_deref().unwrap_or_default();
    let (bridge, found) = (cohorte_settings(app), roots(app, routes));
    roots::drive_of(routes.settings(), &bridge, &found, site, &ticket.key)
}

/// FR-6: the account an error names is asked again who it is, when it says it refused.
fn after_error(app: &AppHandle, e: &AppError) {
    let id = e.detail.as_ref().and_then(|d| d["connectionId"].as_str());
    if let Some(conn) = id.and_then(|id| find(app, id).ok()) {
        after::<()>(app, &conn, &Err(e.clone()));
    }
}

/// [`after_error`] for the lines of one hand back or one mirrored ticket: they have one account.
fn after_write(app: &AppHandle, results: &[super::JiraWriteResult]) {
    if let Some(e) = results.iter().find_map(|r| r.error.as_ref()) {
        after_error(app, e);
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

/// francois:jira:epics — `JiraEpicsInput { projectId?, connectionId?, refresh? }` → one group per
/// connection in scope, each with its own error (jira-epic-cohorte FR-1, FR-1a).
#[tauri::command(async)]
pub fn jira_epics(
    app: AppHandle,
    project_id: Option<String>,
    connection_id: Option<String>,
    refresh: Option<bool>,
) -> IpcResult<JiraEpicsData> {
    let input = EpicsInput {
        project_id,
        connection_id,
        refresh: refresh.unwrap_or(false),
    };
    let run = || {
        let asks = epic::plan(&settings(&app)?, &all(&app)?, &input)?;
        let mut groups = epic::run(&asks, input.refresh);
        for e in groups.iter().filter_map(|g| g.error.as_ref()) {
            after_error(&app, e);
        }
        let conducting = conducting(&app);
        for e in groups.iter_mut().flat_map(|g| g.epics.iter_mut()) {
            e.conducted_by = super::epic_start::conducted_by(
                conducting.iter().map(|(id, r)| (id.as_str(), r)),
                &e.ticket,
            );
        }
        Ok::<_, AppError>(JiraEpicsData { groups })
    };
    run().into()
}

/// francois:jira:epic — `JiraEpicInput { key, site? }` → the epic and its tickets, read with the
/// account its project is mapped with (jira-epic-cohorte FR-1b–FR-4). Writes nothing anywhere.
#[tauri::command(async)]
pub fn jira_epic(app: AppHandle, key: String, site: Option<String>) -> IpcResult<JiraEpicDetail> {
    read_epic_as(
        &app,
        &key,
        site.as_deref(),
        super::tickets::EpicRead::Picker,
    )
    .into()
}

/// `jira_epic`'s read, also the one `jira_epic_start` and `jira_epic_refresh` make again
/// (jira-epic-cohorte FR-24, FR-32), with `conductedBy` filled.
pub(crate) fn read_epic(
    app: &AppHandle,
    key: &str,
    site: Option<&str>,
) -> Result<JiraEpicDetail, AppError> {
    read_epic_as(app, key, site, super::tickets::EpicRead::Decision)
}

fn read_epic_as(
    app: &AppHandle,
    key: &str,
    site: Option<&str>,
    kind: super::tickets::EpicRead,
) -> Result<JiraEpicDetail, AppError> {
    let routes = routes(app)?;
    let at = epic::locate(&routes, site, key)?;
    let conn = find(app, &at.route.connection.id)?;
    let result = super::tickets::epic_read(&conn.service.epic_gate, kind, || {
        // No root while the bridge is off: no ticket can be taken then.
        let found = if cohorte_settings(app).bridge_enabled() {
            roots(app, &routes)
        } else {
            Vec::new()
        };
        epic::read(&routes, &at, &found)
    });
    after(app, &conn, &result);
    let mut detail = result?;
    detail.conducted_by = conducted_by(app, &detail.ticket);
    Ok(detail)
}

/// Every live orchestrator that conducts an epic, with that epic (read through the fleets, since
/// `jira` never names `session`).
fn conducting(app: &AppHandle) -> Vec<(String, TicketRef)> {
    let Some(host) = app.try_state::<crate::orchestrator::persist::FleetHostSlot>() else {
        return Vec::new();
    };
    let host = host.0.clone();
    let mut out = Vec::new();
    for id in host.orchestrators() {
        host.with_fleet(&id, &mut |f| {
            if let Some(e) = &f.config.epic {
                out.push((id.clone(), e.epic.clone()));
            }
            false
        });
    }
    out
}

/// jira-epic-cohorte FR-24: the live orchestrator that conducts `epic`, by site + Jira id.
pub(crate) fn conducted_by(app: &AppHandle, epic: &TicketRef) -> Option<String> {
    let all = conducting(app);
    super::epic_start::conducted_by(all.iter().map(|(id, r)| (id.as_str(), r)), epic)
}

/// jira-epic-cohorte FR-26: each chosen ticket read with **its own** account, for the first
/// message. A ticket that cannot be read is still listed, saying why.
pub(crate) fn epic_brief(app: &AppHandle, detail: &JiraEpicDetail, tickets: &[String]) -> String {
    use super::epic_brief::{compose, BriefEpic, BriefTicket};
    let routes = routes(app).ok();
    let site = detail.ticket.site.as_deref();
    let brief: Vec<BriefTicket> = tickets
        .iter()
        .filter_map(|key| detail.children.iter().find(|c| &c.ticket.key == key))
        .map(|c| {
            let mut t = BriefTicket {
                key: c.ticket.key.clone(),
                kind: c.ticket.kind.clone(),
                project: project_name(app, c.project_id.as_deref()),
                summary: c.ticket.summary.clone(),
                blocked_by: c.blocked_by.clone(),
                ..BriefTicket::default()
            };
            let route = routes
                .as_ref()
                .and_then(|r| r.of_ticket(site, &c.ticket.key));
            match route.map(|r| (r.client.issue(&c.ticket.key), r.settings)) {
                Some((Ok(issue), settings)) => {
                    let source = &settings.criteria_source;
                    t.criteria = super::criteria::extract_criteria(&issue, source);
                    t.description = super::criteria::description_without_criteria(&issue, source);
                }
                Some((Err(e), _)) => t.unread = Some(e.message),
                None => t.unread = Some("no Jira account is mapped to its project".into()),
            }
            t
        })
        .collect();
    let epic = BriefEpic {
        key: &detail.ticket.key,
        summary: &detail.ticket.summary,
        goal: &detail.goal,
    };
    compose(&epic, &brief, &crate::ids::uuid())
}

fn project_name(app: &AppHandle, id: Option<&str>) -> String {
    id.and_then(|id| crate::project::name_and_root(app, id).ok())
        .map_or_else(|| "(not mapped)".into(), |(name, _)| name)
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
            c.service.forget_lists();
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

/// jira-cohorte-bridge (JI-9): `jira.json` › `cohorte`, defaults when absent (FR-22/FR-23), without
/// the table of a connection that is gone (jira-multi-account FR-52).
fn cohorte_settings(app: &AppHandle) -> JiraCohorteSettings {
    let mut s = data_dir(app)
        .map(|d| super::bridge::load_cohorte_settings(&d))
        .unwrap_or_default();
    if let Ok(accounts) = accounts(app) {
        let known = |id: &str| accounts.all.iter().any(|c| c.id == id);
        s.tables.retain(|t| known(&t.connection_id));
    }
    s
}

/// francois:jira:cohorteSettings — `void` → `JiraCohorteSettings` (jira-cohorte-bridge FR-22/FR-23).
/// Read from disk on every call — the next layers' accessors run on this value.
#[tauri::command(async)]
pub fn jira_cohorte_settings(app: AppHandle) -> IpcResult<JiraCohorteSettings> {
    check_connections(&app)
        .map(|()| cohorte_settings(&app))
        .into()
}

/// francois:jira:saveCohorteSettings — `invoke('jira_save_cohorte_settings', { settings })`
/// (jira-cohorte-bridge FR-21–FR-23, JI-12). Validates and writes `jira.json` › `cohorte` only:
/// no Jira call, no event, no mirror memory — a new table applies from the next stage change.
/// Returns what was saved. Errors: `INVALID_INPUT { field: 'tables' }`,
/// `JIRA_CONNECTION_NOT_FOUND`, `INTERNAL`.
#[tauri::command(async)]
pub fn jira_save_cohorte_settings(
    app: AppHandle,
    settings: JiraCohorteSettings,
) -> IpcResult<JiraCohorteSettings> {
    let run = || {
        let (accounts, dir) = (accounts(&app)?, data_dir(&app)?);
        super::bridge_settings::save_cohorte_settings(&dir, &settings, &accounts)
    };
    run().into()
}

/// francois:jira:cohorteDraft — `CohorteDraftInput { site, key, root, name? }` →
/// `CohorteDraftData` (jira-cohorte-bridge FR-7/FR-8). Reads the issue once, with the ticket's
/// account; writes nothing anywhere. Refuses a ticket cohorte already drives
/// (`JIRA_COHORTE_ALREADY_FILED`, FR-7), one whose key is of two sites there
/// (`JIRA_COHORTE_AMBIGUOUS`) and a root that is not the mapped project's detected cohorte root.
#[tauri::command(async)]
pub fn jira_cohorte_draft(
    app: AppHandle,
    site: String,
    key: String,
    root: String,
    name: Option<String>,
) -> IpcResult<super::bridge::CohorteDraftData> {
    let result = cohorte_draft(&app, &site, &key, &root, name.as_deref());
    if let Err(e) = &result {
        after_error(&app, e);
    }
    result.into()
}

/// `jira_cohorte_draft`'s work, which the epic driver also runs (jira-epic-cohorte FR-17 step 3).
pub(super) fn cohorte_draft(
    app: &AppHandle,
    site: &str,
    key: &str,
    root: &str,
    name: Option<&str>,
) -> Result<super::bridge::CohorteDraftData, AppError> {
    use super::bridge;
    let app = app.clone();
    let (site, root) = (site.to_string(), root.to_string());
    let run = || {
        let key = key.trim();
        super::link::check_fileable(key)?;
        let routes = routes(&app)?;
        if !routes.settings().enabled {
            return Err(super::tickets::not_enabled());
        }
        let project = super::project_of(key);
        let route = routes
            .of_ticket(Some(&site), key)
            .ok_or_else(|| not_mapped(Some(&site), project))?;
        let found = roots(&app, &routes);
        let cohorte = roots::root_of(&found, &site, key)
            .filter(|_| cohorte_settings(&app).bridge_enabled())
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::CohorteNotDetected,
                    "cohorte 4.2 or later is not detected for this ticket's project.",
                )
            })?;
        if let Some(sites) = cohorte.ambiguous(project) {
            return Err(roots::ambiguous_key(project, &sites));
        }
        if !crate::cohorte::same_root(&cohorte.view.root, &root) {
            return Err(AppError::with_detail(
                ErrorCode::InvalidInput,
                "That is not this project's cohorte root.",
                serde_json::json!({ "field": "root" }),
            ));
        }
        if let Some(link) = bridge::drive_in(key, &cohorte.view)? {
            return Err(bridge::already_filed(&link));
        }
        let issue = route.client.issue(key)?;
        let mut src = bridge::DraftSource::from_issue(&issue, &route.settings.criteria_source);
        src.key = key.to_string();
        let name = name
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(issue.summary.as_str());
        bridge::draft(&src, name)
    };
    run()
}

/// jira-epic-cohorte FR-17 step 2, §7 (jira-multi-account FR-24, FR-49): why a step not filed yet
/// must not be adopted or filed — its account is gone, or its project's root is another one now,
/// or two sites share its key. Reads the kept documents only; see `epic_route::route_error`.
pub(super) fn epic_route_error(
    app: &AppHandle,
    ticket: &TicketRef,
    step_root: &str,
) -> Option<AppError> {
    let routes = match routes(app) {
        Ok(r) => r,
        Err(e) => return Some(e),
    };
    let found = roots(app, &routes);
    let unusable = |id: &str| find(app, id).ok().and_then(|c| c.unusable());
    super::epic_route::route_error(
        &super::epic_route::Now {
            settings: routes.settings(),
            connections: routes.connections(),
            roots: &found,
            bridge_enabled: cohorte_settings(app).bridge_enabled(),
            unusable: &unusable,
        },
        ticket,
        step_root,
    )
}

/// jira-cohorte-bridge FR-9b: `CohorteHostInput`, checked against the ticket's account and its
/// root. The session side calls this, so `session` names `jira`, never `cohorte` (no cycle:
/// `cohorte` already names `session`).
pub fn validate_host_in_app(
    app: &AppHandle,
    input: super::bridge::CohorteHostInput,
) -> Result<super::bridge::HostPlan, AppError> {
    let routes = routes(app)?;
    let key = input.ticket.key.trim().to_string();
    let site = input.ticket.site.clone().unwrap_or_default();
    let settings = routes.settings_for(Some(&site), &key);
    let on = settings.enabled && cohorte_settings(app).bridge_enabled();
    let found = roots(app, &routes);
    let root = roots::root_of(&found, &site, &key).filter(|_| on);
    let plan = super::bridge::validate_host(input, &settings, root.map(|r| &r.view))?;
    let project = super::project_of(&key);
    match root.and_then(|r| r.ambiguous(project)) {
        Some(sites) => Err(roots::ambiguous_key(project, &sites)),
        None => Ok(plan),
    }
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

/// Why Francois's own writes are off for a ticket; `None` when they are on.
fn not_ours(drive: &Drive) -> Option<super::WriteReason> {
    match drive {
        Drive::Undriven => None,
        Drive::Cohorte(_) => Some(super::WriteReason::Cohorte),
        Drive::Ambiguous => Some(super::WriteReason::Ambiguous),
    }
}

/// FR-18 step 3 / FR-31: the start write, with the ticket's account (`writes.rs`).
///
/// jira-cohorte-bridge FR-10: a ticket cohorte drives gets `skipped / cohorte` instead, and one
/// nobody can attribute `skipped / ambiguous` (jira-multi-account FR-49).
pub fn start_write(app: &AppHandle, ticket: &TicketRef, ticked: bool) -> super::JiraWriteResult {
    // Asked again: the account may be gone since the start was validated.
    let routes = match routes(app) {
        Ok(r) => r,
        Err(e) => return super::writes::start_failed(e, now_ms()),
    };
    if ticked {
        match drive(app, &routes, ticket).map(|d| not_ours(&d)) {
            Ok(Some(why)) => return super::writes::start_skipped(why, now_ms()),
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
    // jira-cohorte-bridge FR-10: while cohorte drives the ticket, Francois's own hand-back writes
    // are off (the mirror, JI-10, is its only Jira writer).
    if let Some(why) = not_ours(&drive(app, &routes(app)?, ticket)?) {
        return Ok(super::writes::hand_back_skipped(lines, why, now_ms()));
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

/// FR-11–FR-18 for one root, on the mirror's thread: links derived from the kept documents, one
/// [`super::mirror::run`] pass, results into each ticket's `lastWrites` + a `mirror` event.
/// Returns whether a change is still queued (a write failed — replayed later).
pub(super) fn mirror_root(app: &AppHandle, root: &str) -> bool {
    use super::mirror;
    let Ok(routes) = routes(app) else {
        return false;
    };
    let bridge = cohorte_settings(app);
    if !routes.settings().enabled || !bridge.bridge_enabled() {
        return false;
    }
    let found = roots(app, &routes);
    let this = found
        .iter()
        .find(|r| crate::cohorte::same_root(&r.view.root, root));
    let lines = this.map_or_else(Vec::new, |r| mirror::lines(&routes, r, &bridge));
    let (Ok((state, dir)), Ok(config)) = (work_store(app), config_dir(app)) else {
        return false;
    };
    if lines.is_empty() {
        return false;
    }
    let old_site = super::import::old_site(&config);
    let mut resting = state
        .mirror_resting
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let pass = state.mirror.with(&dir, old_site.as_deref(), |memory| {
        let pass = mirror::run(&lines, memory, &mut resting, now_ms());
        let changed = pass.changed;
        (pass, changed)
    });
    drop(resting);
    for o in pass.outcomes {
        after_write(app, &o.writes);
        let known = || state.work.id_for_key(&dir, &o.site, &o.key);
        let Some(ticket_id) = o.ticket_id.or_else(known) else {
            continue; // Jira never answered for it and no session carries it: nothing to show
        };
        let ticket = TicketIdentity::new(Some(&o.site), &ticket_id);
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
    pass.pending
}

// ---------- jira-cohorte-bridge JI-11 (FRAN-38): the CP4 watch ----------

/// FR-20 / FR-20b: one pass of the CP4 watch on its own thread — reads only, then one
/// `cp4.proposal` event per changed reading. Nothing here runs cohorte or writes Jira.
pub(super) fn cp4_tick(app: &AppHandle, hidden: bool) {
    use super::cp4;
    let Ok(routes) = routes(app) else {
        return;
    };
    let bridge = cohorte_settings(app);
    let on = cp4::watch_on(routes.settings().enabled, &bridge);
    let lines = if on {
        cp4::lines(&routes, &roots(app, &routes), &bridge)
    } else {
        Vec::new()
    };
    let state = app.state::<Arc<JiraState>>();
    let changed = {
        let mut watch = state.cp4.lock().unwrap_or_else(|p| p.into_inner());
        let changed = cp4::pass(&mut watch, &lines, on, now_ms(), hidden);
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
