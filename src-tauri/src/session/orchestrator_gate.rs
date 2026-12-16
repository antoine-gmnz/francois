//! orchestrator FR-6..FR-13: the engine side of `OrchestratorGate` — the
//! `GateHost` it reads through, and `install_orchestrator_gate`, which puts
//! the gate in the CLI server's slot (replacing `DenyAllGate`).
//!
//! `session` names `orchestrator` and `cli`, never the reverse: the gate only
//! sees this file through the `GateHost` trait, and the CLI server only sees
//! the gate through its `GateSlot` (built by `orchestrator::gate::cli_slot`).

use super::{persist, Engine};
use crate::ipc::{AppError, ErrorCode};
use crate::orchestrator::gate::{cli_slot, AcceptedStep, CallerKind, GateHost, OrchestratorGate};
use crate::orchestrator::persist::{
    FleetHost, FleetHostSlot, FleetSlot, FleetStore, PersistedFleet,
};
use crate::orchestrator::policy::{PolicySnapshot, ScopeProjectInfo};
use crate::orchestrator::ticket::HostRequest;
use crate::orchestrator::{fleet, SpawnPlan};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

pub(crate) const ORCHESTRATOR_EVENT_CHANNEL: &str = "francois://orchestrator/event";

/// Managed state: the concrete gate, for the `orchestrator_*` commands.
pub(crate) struct OrchestratorGateState(pub(crate) Arc<OrchestratorGate>);

/// Crate-root wiring (main.rs `.setup()`): one gate, managed twice — as itself
/// for the commands, and as the CLI server's `SpawnGate` — and the fleets' `FleetStore`.
pub fn install_orchestrator_gate(app: &AppHandle) {
    let gate = Arc::new(OrchestratorGate::new(Arc::new(AppGateHost(app.clone()))));
    app.manage(cli_slot(gate.clone()));
    app.manage(OrchestratorGateState(gate));
    app.manage(FleetSlot(Arc::new(AppFleetStore(app.clone()))));
    // jira-epic-cohorte FR-15: the epic driver's way back to the engine.
    app.manage(FleetHostSlot(Arc::new(AppFleetStore(app.clone()))));
}

/// What cohorte's documents move in a fleet comes in through here (jira-epic-cohorte FR-7).
struct AppFleetStore(AppHandle);

impl FleetStore for AppFleetStore {
    fn update(&self, f: &dyn Fn(&mut PersistedFleet) -> bool) {
        let engine = self.0.state::<Engine>();
        let changed = engine.update_fleets(f);
        if changed.is_empty() {
            return;
        }
        persist(&self.0, &engine);
        for id in &changed {
            super::orchestrator_pump::emit_now(&self.0, id);
        }
    }
}

impl FleetHost for AppFleetStore {
    fn orchestrators(&self) -> Vec<String> {
        let engine = self.0.state::<Engine>();
        let map = engine.sessions_guard();
        map.values()
            .filter(|s| s.fleet.is_some())
            .map(|s| s.id.clone())
            .collect()
    }

    fn with_fleet(
        &self,
        orchestrator_id: &str,
        f: &mut dyn FnMut(&mut PersistedFleet) -> bool,
    ) -> bool {
        let engine = self.0.state::<Engine>();
        let changed = engine.with_session_mut(orchestrator_id, |s| s.fleet.as_mut().map(&mut *f));
        match changed.flatten() {
            None => false,
            Some(changed) => {
                if changed {
                    persist(&self.0, &engine);
                    super::orchestrator_pump::emit_now(&self.0, orchestrator_id);
                }
                true
            }
        }
    }

    fn live_host(&self, ticket: &crate::ticket_ref::TicketRef) -> Option<String> {
        let engine = self.0.state::<Engine>();
        super::commands::epic_live_host(&engine, ticket)
    }

    fn host(&self, request: &HostRequest) -> Result<String, AppError> {
        super::commands::epic_host(&self.0, request)
    }
}

/// The installed gate; `None` before setup (or in a build without one).
pub(crate) fn gate_of(app: &AppHandle) -> Option<Arc<OrchestratorGate>> {
    app.try_state::<OrchestratorGateState>()
        .map(|s| s.0.clone())
}

impl Engine {
    /// FR-17 over the children of `orchestrator_id`. A child with no metrics
    /// yet has used nothing; a reported-but-null counter makes it partial.
    pub(crate) fn orchestrator_tokens(&self, orchestrator_id: &str) -> (u64, bool) {
        let map = self.sessions_guard();
        fleet::sum_tokens(
            map.values()
                .filter(|s| s.parent_id.as_deref() == Some(orchestrator_id))
                .filter_map(|s| s.metrics.as_ref())
                .map(|m| (m.input_tokens, m.output_tokens)),
        )
    }

    /// The live `FleetState` of an orchestrator; `None` for a plain session.
    pub(crate) fn fleet_state(
        &self,
        orchestrator_id: &str,
        pending: Option<SpawnPlan>,
    ) -> Option<crate::orchestrator::FleetState> {
        let persisted = self
            .with_session(orchestrator_id, |s| s.fleet.clone())
            .flatten()?;
        let tokens = self.orchestrator_tokens(orchestrator_id);
        Some(fleet::state_of(
            orchestrator_id,
            &persisted,
            pending,
            tokens,
        ))
    }
}

/// `(id, label)` of the catalog a child on `account_id` would pick from.
/// Claude Code reads the warm cache plus the CLI's tier aliases, never the
/// network (the gate runs on the CLI server's thread); a cold cache is an
/// empty catalog, i.e. unverifiable (the `model` check then passes).
fn catalog_of(app: &AppHandle, account_id: &str) -> Vec<(String, String)> {
    use crate::account::AccountKind;
    let models = if crate::account::kind_of(app, account_id) == AccountKind::ClaudeCodeOauth {
        let cached = super::models::model_cache()
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default();
        if cached.is_empty() {
            return Vec::new();
        }
        cached
            .into_iter()
            .chain(super::models::catalog())
            .collect::<Vec<_>>()
    } else {
        super::models::catalog_for_account(app, Some(account_id), false)
            .map(|c| c.models)
            .unwrap_or_default()
    };
    models.into_iter().map(|m| (m.id, m.label)).collect()
}

/// One scope project as FR-7/FR-8 see it; `None` once it left the registry.
fn scope_project(app: &AppHandle, id: &str) -> Option<ScopeProjectInfo> {
    let seed = crate::project::session_seed(app, id)?;
    let (name, root) = crate::project::name_and_root(app, id).ok()?;
    let host = crate::diff::GitHost::of(&root);
    let remote = super::worktree::git::remote_name(&host, &root);
    let default_branch = super::worktree::git::default_branch(&host, &root, remote.as_deref());
    let account = crate::account::resolve_new_session_account(app, seed.account_id.as_deref())
        .unwrap_or_else(|_| crate::account::default_account_id(app));
    Some(ScopeProjectInfo {
        id: id.to_string(),
        name,
        default_model: seed.model_id.filter(|m| !m.trim().is_empty()),
        default_branch,
        catalog: catalog_of(app, &account),
    })
}

struct AppGateHost(AppHandle);

impl GateHost for AppGateHost {
    fn caller(&self, session_id: &str) -> Option<CallerKind> {
        self.0
            .state::<Engine>()
            .with_session(session_id, |s| CallerKind {
                parent_id: s.parent_id.clone(),
                orchestrator: s.is_orchestrator(),
            })
    }

    fn snapshot(&self, orchestrator_id: &str) -> Option<PolicySnapshot> {
        let engine = self.0.state::<Engine>();
        let (name, persisted) = engine
            .with_session(orchestrator_id, |s| {
                s.fleet.clone().map(|f| (s.name.clone(), f))
            })
            .flatten()?;
        // Registry reads and git probes happen with no engine lock held.
        let scope = persisted
            .config
            .scope
            .iter()
            .filter_map(|id| scope_project(&self.0, id))
            .collect();
        Some(PolicySnapshot {
            branch_segment: super::worktree::worktree_slug(&name),
            name,
            live_steps: fleet::live_steps(&persisted.steps),
            tokens_used: engine.orchestrator_tokens(orchestrator_id).0,
            paused: persisted.paused,
            has_pending: false,
            planned_tickets: fleet::planned_tickets(
                &persisted.steps,
                persisted
                    .config
                    .epic
                    .as_ref()
                    .map_or("", |e| e.site.as_str()),
            ),
            user_edit: false,
            scope,
            config: persisted.config,
        })
    }

    fn accept(&self, plan: &SpawnPlan) -> Result<Vec<AcceptedStep>, AppError> {
        let engine = self.0.state::<Engine>();
        let mut added = fleet::queued_steps(plan);
        fleet::stamp_accepted(&mut added, super::now_ms());
        let recorded = engine.with_session_mut(&plan.orchestrator_id, |s| {
            s.fleet.as_mut().map(|f| {
                if let Some(epic) = f.config.epic.as_mut() {
                    fleet::mark_chosen(epic, &added);
                }
                f.steps.extend(added.iter().cloned());
            })
        });
        if recorded.flatten().is_none() {
            return Err(AppError::new(
                ErrorCode::SessionNotFound,
                "the orchestrator is gone",
            ));
        }
        persist(&self.0, &engine);
        Ok(added
            .into_iter()
            .map(|s| AcceptedStep {
                name: s.step.name,
                session_id: None,
                queued: true,
            })
            .collect())
    }

    fn fleet_changed(&self, orchestrator_id: &str, pending: Option<&SpawnPlan>) {
        super::orchestrator_pump::emit_fleet(&self.0, orchestrator_id, pending.cloned());
        // FR-12/FR-15: an accepted plan's steps are queued; the queue decides.
        // Called with no gate lock held, so the pump may read the pending plan.
        super::orchestrator_pump::kick(&self.0, orchestrator_id);
    }
}
