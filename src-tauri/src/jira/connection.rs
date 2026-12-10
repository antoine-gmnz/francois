//! FR-4: the connection state. `cli-missing` (no `acli` on PATH) · `signed-out` (no usable
//! login) · `connected` (site + user) · `error` (the probe failed otherwise, with the error).
//! The probe is cached for the process and re-run by `jira_test`, by a settings save (JI-3), and
//! after any call that comes back with an auth failure.

use super::client::{JiraClient, Whoami};
use super::{ConnectionState, JiraConnection, Transport};
use crate::ipc::{AppError, ErrorCode};
use std::sync::Mutex;

pub fn from_probe(result: Result<Whoami, AppError>, now: i64) -> JiraConnection {
    let mut c = JiraConnection {
        state: ConnectionState::Connected,
        transport: Transport::Acli,
        site: None,
        user: None,
        checked_at: now,
        error: None,
    };
    match result {
        Ok(w) => {
            c.site = w.site;
            c.user = w.user;
        }
        Err(e) => match e.code {
            ErrorCode::JiraCliMissing => c.state = ConnectionState::CliMissing,
            ErrorCode::JiraNotConnected => c.state = ConnectionState::SignedOut,
            _ => {
                c.state = ConnectionState::Error;
                c.error = Some(e);
            }
        },
    }
    c
}

/// FR-4: an auth failure makes the cached connection stale and calls for a re-probe — except
/// Jira turned off in Settings (FR-11b), where no `acli` call may be made at all.
pub fn should_reprobe(e: &AppError) -> bool {
    let disabled = e
        .detail
        .as_ref()
        .and_then(|d| d.get("disabled"))
        .and_then(|d| d.as_bool())
        == Some(true);
    !disabled
        && matches!(
            e.code,
            ErrorCode::JiraNotConnected | ErrorCode::JiraCliMissing
        )
}

/// FR-5: at most one probe runs at a time. `last` is only held to read or write the result;
/// `probing` is held across the spawn.
#[derive(Default)]
pub struct ConnectionCache {
    last: Mutex<Option<JiraConnection>>,
    probing: Mutex<()>,
}

impl ConnectionCache {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<JiraConnection>> {
        self.last.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn cached(&self) -> Option<JiraConnection> {
        self.slot().clone()
    }

    fn run(&self, client: &dyn JiraClient, now: i64) -> JiraConnection {
        let c = from_probe(client.whoami(), now);
        *self.slot() = Some(c.clone());
        c
    }

    /// `jira_test`: probes now (after any probe already in flight) and keeps the result.
    pub fn probe(&self, client: &dyn JiraClient, now: i64) -> JiraConnection {
        let _one = self.probing.lock().unwrap_or_else(|p| p.into_inner());
        self.run(client, now)
    }

    /// `jira_status`: the cached state, probing only the first time — concurrent first callers
    /// share one probe.
    pub fn get_or_probe(&self, client: &dyn JiraClient, now: i64) -> JiraConnection {
        if let Some(c) = self.cached() {
            return c;
        }
        let _one = self.probing.lock().unwrap_or_else(|p| p.into_inner());
        match self.cached() {
            Some(c) => c,
            None => self.run(client, now),
        }
    }

    /// After an auth failure: re-probe unless one is already running (that one will refresh the
    /// state). `None` when skipped.
    pub fn reprobe_if_idle(&self, client: &dyn JiraClient, now: i64) -> Option<JiraConnection> {
        let _one = match self.probing.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return None,
        };
        Some(self.run(client, now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::fake::FakeClient;
    use crate::jira::UserRef;

    #[test]
    fn each_probe_outcome_maps_to_its_state() {
        let ok = from_probe(
            Ok(Whoami {
                site: Some("acme.atlassian.net".into()),
                user: Some(UserRef {
                    account_id: "a".into(),
                    display_name: "Antoine G.".into(),
                }),
            }),
            7,
        );
        assert_eq!(ok.state, ConnectionState::Connected);
        assert_eq!(ok.site.as_deref(), Some("acme.atlassian.net"));
        assert_eq!(ok.checked_at, 7);

        let code = |c| from_probe(Err(AppError::new(c, "x")), 0);
        assert_eq!(
            code(ErrorCode::JiraCliMissing).state,
            ConnectionState::CliMissing
        );
        assert_eq!(
            code(ErrorCode::JiraNotConnected).state,
            ConnectionState::SignedOut
        );
        let e = code(ErrorCode::JiraUnreachable);
        assert_eq!(e.state, ConnectionState::Error);
        assert_eq!(e.error.unwrap().code, ErrorCode::JiraUnreachable);
    }

    #[test]
    fn turned_off_never_reprobes_and_real_auth_failures_do() {
        assert!(!should_reprobe(&crate::jira::tickets::not_enabled()));
        assert!(should_reprobe(&AppError::new(
            ErrorCode::JiraNotConnected,
            "x"
        )));
        assert!(should_reprobe(&AppError::new(
            ErrorCode::JiraCliMissing,
            "x"
        )));
        assert!(!should_reprobe(&AppError::new(
            ErrorCode::JiraUnreachable,
            "x"
        )));
    }

    #[test]
    fn a_reprobe_is_skipped_while_one_runs() {
        let fake = FakeClient::default();
        let cache = ConnectionCache::default();
        let held = cache.probing.lock().unwrap();
        assert!(cache.reprobe_if_idle(&fake, 1).is_none());
        drop(held);
        assert!(cache.reprobe_if_idle(&fake, 2).is_some());
        assert_eq!(fake.calls(), vec!["whoami"]);
    }

    #[test]
    fn concurrent_first_status_calls_share_one_probe() {
        let fake = std::sync::Arc::new(FakeClient::default());
        let cache = std::sync::Arc::new(ConnectionCache::default());
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (f, c) = (fake.clone(), cache.clone());
                std::thread::spawn(move || c.get_or_probe(&f, 1))
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(fake.calls().len(), 1);
    }

    #[test]
    fn the_probe_is_cached_until_asked_again() {
        let fake = FakeClient::default();
        let cache = ConnectionCache::default();
        cache.get_or_probe(&fake, 1);
        cache.get_or_probe(&fake, 2);
        assert_eq!(fake.calls(), vec!["whoami"]);
        assert_eq!(cache.probe(&fake, 3).checked_at, 3);
        assert_eq!(fake.calls().len(), 2);
    }
}
