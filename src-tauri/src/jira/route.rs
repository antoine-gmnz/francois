//! jira-multi-account FR-24 / FR-46 at run time: **the** way from a ticket to the account that
//! reads and writes it — site + Jira project → mapping → connection. `jira_get`, `jira_start` and
//! each line of `jira_hand_back` go through [`Routes::find`]; what it does not find is *not
//! mapped*, with no request and no other account tried.

use super::client::JiraClient;
use super::connection::Connection;
use super::credentials::SavedConnection;
use super::{project_of, resolve, ConnectionSettings, JiraSettings};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::sync::Arc;

/// The settings and the connections as they are now. Read again for each write (FR-46), so an
/// account removed meanwhile is not used.
pub struct Routes {
    settings: JiraSettings,
    saved: Vec<SavedConnection>,
    /// Beside `saved`, one for one.
    clients: Vec<Arc<dyn JiraClient>>,
}

/// The account of one ticket: its client, and the settings as they apply to it alone.
#[derive(Clone)]
pub struct Route {
    pub connection: SavedConnection,
    pub client: Arc<dyn JiraClient>,
    pub settings: ConnectionSettings,
}

impl Routes {
    pub fn new(settings: JiraSettings, connections: &[Arc<Connection>]) -> Self {
        Routes {
            settings,
            saved: connections.iter().map(|c| c.saved()).collect(),
            clients: connections
                .iter()
                .map(|c| c.service.client.clone())
                .collect(),
        }
    }

    pub fn settings(&self) -> &JiraSettings {
        &self.settings
    }

    /// FR-24: the account `project_key` of `site` is mapped with. Nothing else is tried.
    pub fn find(&self, site: Option<&str>, project_key: &str) -> Option<Route> {
        let (_, connection) = resolve(&self.settings, &self.saved, site, project_key)?;
        let at = self.saved.iter().position(|c| c.id == connection.id)?;
        Some(Route {
            connection: connection.clone(),
            client: self.clients[at].clone(),
            settings: self.settings.for_connection(&connection.id),
        })
    }

    pub fn connections(&self) -> &[SavedConnection] {
        &self.saved
    }

    /// Every account, for the passes that go over all of them (cohorte's mirror, CP4).
    pub fn each(&self) -> impl Iterator<Item = Route> + '_ {
        let all = self.saved.iter().zip(&self.clients);
        all.map(|(connection, client)| Route {
            connection: connection.clone(),
            client: client.clone(),
            settings: self.settings.for_connection(&connection.id),
        })
    }

    /// [`Self::find`] for a ticket's key.
    pub fn of_ticket(&self, site: Option<&str>, key: &str) -> Option<Route> {
        self.find(site, project_of(key))
    }

    /// The settings a ticket is started with: its account's, or — on no account — ones where
    /// nothing is mapped, so that validation ends on *not mapped*.
    pub fn settings_for(&self, site: Option<&str>, key: &str) -> ConnectionSettings {
        self.of_ticket(site, key)
            .map_or_else(|| self.settings.for_connection(""), |r| r.settings)
    }

    #[cfg(test)]
    pub fn with_clients(
        settings: JiraSettings,
        accounts: Vec<(SavedConnection, Arc<dyn JiraClient>)>,
    ) -> Self {
        let (saved, clients) = accounts.into_iter().unzip();
        Routes {
            settings,
            saved,
            clients,
        }
    }
}

/// FR-46: no account covers this project on this site.
pub fn not_mapped(site: Option<&str>, project_key: &str) -> AppError {
    let mut detail = json!({ "projectKey": project_key });
    if let Some(site) = site {
        detail["site"] = json!(site);
    }
    AppError::with_detail(
        ErrorCode::JiraProjectNotMapped,
        "This Jira project is not mapped in Settings › Jira.",
        detail,
    )
}
