//! FR-4: the connection state. `signed-out` (no token saved, or Jira refused it) · `connected`
//! (site + user) · `error` (the probe failed otherwise, with the error). The probe is cached for
//! the process and re-run by `jira_test`, by `jira_connect` / `jira_disconnect` (FR-3b), by a
//! settings save (JI-3), and after any call that comes back with an auth failure.

use super::client::{JiraClient, Whoami};
use super::credentials::{self, CredentialSlot, SavedMeta};
use super::rest::{Http, RestClient};
use super::{ConnectionState, JiraConnectInput, JiraConnection, Transport};
use crate::ipc::{AppError, ErrorCode};
use std::path::Path;
use std::sync::Mutex;

/// FR-3b `jira_connect`: validate, probe `GET /myself` with the **candidate** credentials, and
/// save only on success. Any error leaves the files, the slot and the cached probe as they were.
pub fn connect(
    http: &dyn Http,
    slot: &CredentialSlot,
    cache: &ConnectionCache,
    dir: &Path,
    input: JiraConnectInput,
    now: i64,
) -> Result<JiraConnection, AppError> {
    let creds = credentials::from_input(&input.site, &input.email, &input.token)?;
    drop(input);
    let whoami = RestClient::probe_with(http, creds.clone()).map_err(|e| {
        if e.code == ErrorCode::JiraNotConnected {
            // Nothing is saved yet: not *the saved token expired* but *these were refused*.
            AppError::new(
                ErrorCode::JiraNotConnected,
                "Jira refused this email and API token. Check both — and create the token without scopes.",
            )
        } else {
            e
        }
    })?;
    let meta = credentials::save(dir, &creds, now)?;
    slot.set(Some(creds), Some(meta.clone()));
    let c = from_probe(Ok(whoami), Some(&meta), now);
    cache.replace(c.clone());
    Ok(c)
}

/// FR-3b `jira_disconnect`: the token goes; site and email stay to prefill a reconnect.
pub fn disconnect(
    slot: &CredentialSlot,
    cache: &ConnectionCache,
    dir: &Path,
    now: i64,
) -> Result<JiraConnection, AppError> {
    let meta = credentials::forget_token(dir)?;
    slot.set(None, meta.clone());
    let c = from_probe(
        Err(AppError::new(ErrorCode::JiraNotConnected, "Disconnected.")),
        meta.as_ref(),
        now,
    );
    cache.replace(c.clone());
    Ok(c)
}

/// The probe's outcome, dressed with what is saved (site, email, when the token was saved).
pub fn from_probe(
    result: Result<Whoami, AppError>,
    meta: Option<&SavedMeta>,
    now: i64,
) -> JiraConnection {
    let mut c = JiraConnection {
        state: ConnectionState::Connected,
        transport: Transport::Rest,
        site: meta.map(|m| m.site.clone()),
        email: meta.map(|m| m.email.clone()),
        token_saved_at: meta.and_then(|m| m.token_saved_at),
        user: None,
        checked_at: now,
        error: None,
    };
    match result {
        Ok(w) => {
            c.site = w.site.or(c.site);
            c.user = w.user;
        }
        Err(e) if e.code == ErrorCode::JiraNotConnected => {
            c.state = ConnectionState::SignedOut;
            // A saved token Jira refused: say why (FR-6b *reconnect*). No token: nothing to say.
            if c.token_saved_at.is_some() {
                c.error = Some(e);
            }
        }
        Err(e) => {
            c.state = ConnectionState::Error;
            c.error = Some(e);
        }
    }
    c
}

/// FR-4: an auth failure makes the cached connection stale and calls for a re-probe — except
/// Jira turned off in Settings (FR-11b), where no Jira request may be made at all.
pub fn should_reprobe(e: &AppError) -> bool {
    let disabled = e
        .detail
        .as_ref()
        .and_then(|d| d.get("disabled"))
        .and_then(|d| d.as_bool())
        == Some(true);
    !disabled && e.code == ErrorCode::JiraNotConnected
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

    fn run(&self, client: &dyn JiraClient, meta: Option<&SavedMeta>, now: i64) -> JiraConnection {
        let c = from_probe(client.whoami(), meta, now);
        *self.slot() = Some(c.clone());
        c
    }

    /// `jira_test`: probes now (after any probe already in flight) and keeps the result.
    pub fn probe(
        &self,
        client: &dyn JiraClient,
        meta: Option<&SavedMeta>,
        now: i64,
    ) -> JiraConnection {
        let _one = self.probing.lock().unwrap_or_else(|p| p.into_inner());
        self.run(client, meta, now)
    }

    /// `jira_connect` / `jira_disconnect`: the new state is already known; keep it.
    pub fn replace(&self, c: JiraConnection) {
        let _one = self.probing.lock().unwrap_or_else(|p| p.into_inner());
        *self.slot() = Some(c);
    }

    /// `jira_status`: the cached state, probing only the first time — concurrent first callers
    /// share one probe.
    pub fn get_or_probe(
        &self,
        client: &dyn JiraClient,
        meta: Option<&SavedMeta>,
        now: i64,
    ) -> JiraConnection {
        if let Some(c) = self.cached() {
            return c;
        }
        let _one = self.probing.lock().unwrap_or_else(|p| p.into_inner());
        match self.cached() {
            Some(c) => c,
            None => self.run(client, meta, now),
        }
    }

    /// After an auth failure: re-probe unless one is already running (that one will refresh the
    /// state). `None` when skipped.
    pub fn reprobe_if_idle(
        &self,
        client: &dyn JiraClient,
        meta: Option<&SavedMeta>,
        now: i64,
    ) -> Option<JiraConnection> {
        let _one = match self.probing.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return None,
        };
        Some(self.run(client, meta, now))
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
            Some(&meta(Some(3))),
            7,
        );
        assert_eq!(ok.state, ConnectionState::Connected);
        assert_eq!(ok.transport, Transport::Rest);
        assert_eq!(ok.site.as_deref(), Some("acme.atlassian.net"));
        assert_eq!(ok.email.as_deref(), Some("me@example.com"));
        assert_eq!(ok.token_saved_at, Some(3));
        assert_eq!(ok.checked_at, 7);

        let code = |c| from_probe(Err(AppError::new(c, "x")), None, 0);
        let no_token = code(ErrorCode::JiraNotConnected);
        assert_eq!(no_token.state, ConnectionState::SignedOut);
        assert!(no_token.error.is_none());
        let e = code(ErrorCode::JiraUnreachable);
        assert_eq!(e.state, ConnectionState::Error);
        assert_eq!(e.error.unwrap().code, ErrorCode::JiraUnreachable);
    }

    #[test]
    fn a_refused_saved_token_is_signed_out_with_the_reason_and_the_saved_identity() {
        let c = from_probe(
            Err(AppError::new(ErrorCode::JiraNotConnected, "refused")),
            Some(&meta(Some(3))),
            9,
        );
        assert_eq!(c.state, ConnectionState::SignedOut);
        assert_eq!(c.token_saved_at, Some(3));
        assert_eq!(c.site.as_deref(), Some("acme.atlassian.net"));
        assert_eq!(c.error.unwrap().message, "refused");
    }

    fn meta(saved: Option<i64>) -> SavedMeta {
        SavedMeta {
            site: "acme.atlassian.net".into(),
            email: "me@example.com".into(),
            token_saved_at: saved,
        }
    }

    mod connect {
        use super::super::*;
        use crate::jira::rest::{HttpRequest, HttpResponse, TransportFailure};

        struct Tmp(std::path::PathBuf);
        impl Drop for Tmp {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        fn tmp() -> Tmp {
            let p = std::env::temp_dir().join(format!("jira-connect-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }

        struct One(
            Mutex<Option<Result<HttpResponse, TransportFailure>>>,
            Mutex<Vec<String>>,
        );
        impl Http for One {
            fn send(&self, req: &HttpRequest) -> Result<HttpResponse, TransportFailure> {
                self.1.lock().unwrap().push(req.url.clone());
                self.0.lock().unwrap().take().expect("one request only")
            }
        }
        fn http(status: u16, body: &str) -> One {
            One(
                Mutex::new(Some(Ok(HttpResponse {
                    status,
                    body: body.as_bytes().to_vec(),
                    ..Default::default()
                }))),
                Mutex::new(Vec::new()),
            )
        }
        fn input(token: &str) -> JiraConnectInput {
            JiraConnectInput {
                site: "acme".into(),
                email: "me@example.com".into(),
                token: token.into(),
            }
        }
        const MYSELF: &str = r#"{"accountId":"a1","displayName":"Antoine G."}"#;

        #[test]
        fn accepted_credentials_are_saved_and_signed_in() {
            let dir = tmp();
            let (slot, cache) = (CredentialSlot::default(), ConnectionCache::default());
            let h = http(200, MYSELF);
            let c = connect(&h, &slot, &cache, &dir.0, input("tok-secret"), 5).unwrap();
            assert_eq!(c.state, ConnectionState::Connected);
            assert_eq!(c.site.as_deref(), Some("acme.atlassian.net"));
            assert_eq!(c.email.as_deref(), Some("me@example.com"));
            assert_eq!(c.token_saved_at, Some(5));
            assert_eq!(c.user.as_ref().unwrap().display_name, "Antoine G.");
            assert_eq!(
                h.1.lock().unwrap()[0],
                "https://acme.atlassian.net/rest/api/3/myself"
            );
            assert_eq!(slot.get().unwrap().token, "tok-secret");
            assert_eq!(cache.cached(), Some(c.clone()));
            assert!(!serde_json::to_string(&c).unwrap().contains("tok-secret"));
            assert_eq!(credentials::load(&dir.0).0.unwrap().token, "tok-secret");
        }

        #[test]
        fn refused_credentials_save_nothing_and_keep_the_previous_connection() {
            let dir = tmp();
            let (slot, cache) = (CredentialSlot::default(), ConnectionCache::default());
            connect(
                &http(200, MYSELF),
                &slot,
                &cache,
                &dir.0,
                input("old-token"),
                1,
            )
            .unwrap();
            let before = cache.cached();

            let e =
                connect(&http(401, ""), &slot, &cache, &dir.0, input("new-token"), 2).unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraNotConnected);
            assert!(
                e.message.contains("refused this email and API token"),
                "{}",
                e.message
            );
            assert!(!e.message.contains("new-token"));
            assert_eq!(slot.get().unwrap().token, "old-token");
            assert_eq!(cache.cached(), before);
            assert_eq!(credentials::load(&dir.0).0.unwrap().token, "old-token");

            let offline = One(
                Mutex::new(Some(Err(TransportFailure))),
                Mutex::new(Vec::new()),
            );
            let e = connect(&offline, &slot, &cache, &dir.0, input("new-token"), 3).unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraUnreachable);
            assert_eq!(credentials::load(&dir.0).0.unwrap().token, "old-token");
        }

        #[test]
        fn invalid_input_makes_no_request() {
            let dir = tmp();
            let (slot, cache) = (CredentialSlot::default(), ConnectionCache::default());
            let h = One(Mutex::new(None), Mutex::new(Vec::new()));
            let e = connect(&h, &slot, &cache, &dir.0, input("has space"), 1).unwrap_err();
            assert_eq!(e.detail.unwrap()["field"], "token");
            assert!(h.1.lock().unwrap().is_empty());
        }

        #[test]
        fn disconnect_forgets_the_token_and_keeps_site_and_email() {
            let dir = tmp();
            let (slot, cache) = (CredentialSlot::default(), ConnectionCache::default());
            connect(&http(200, MYSELF), &slot, &cache, &dir.0, input("tok"), 1).unwrap();
            let c = disconnect(&slot, &cache, &dir.0, 2).unwrap();
            assert_eq!(c.state, ConnectionState::SignedOut);
            assert_eq!(c.token_saved_at, None);
            assert!(c.error.is_none());
            assert_eq!(c.email.as_deref(), Some("me@example.com"));
            assert!(slot.get().is_none());
            assert!(credentials::load(&dir.0).0.is_none());
            assert_eq!(cache.cached(), Some(c));
        }
    }

    #[test]
    fn turned_off_never_reprobes_and_real_auth_failures_do() {
        assert!(!should_reprobe(&crate::jira::tickets::not_enabled()));
        assert!(should_reprobe(&AppError::new(
            ErrorCode::JiraNotConnected,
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
        assert!(cache.reprobe_if_idle(&fake, None, 1).is_none());
        drop(held);
        assert!(cache.reprobe_if_idle(&fake, None, 2).is_some());
        assert_eq!(fake.calls(), vec!["whoami"]);
    }

    #[test]
    fn concurrent_first_status_calls_share_one_probe() {
        let fake = std::sync::Arc::new(FakeClient::default());
        let cache = std::sync::Arc::new(ConnectionCache::default());
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (f, c) = (fake.clone(), cache.clone());
                std::thread::spawn(move || c.get_or_probe(&f, None, 1))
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
        cache.get_or_probe(&fake, None, 1);
        cache.get_or_probe(&fake, None, 2);
        assert_eq!(fake.calls(), vec!["whoami"]);
        assert_eq!(cache.probe(&fake, None, 3).checked_at, 3);
        assert_eq!(fake.calls().len(), 2);
    }
}
