//! jira-multi-account FR-5 / FR-6 / FR-9: one connection at run time. Each owns its credential
//! slot, the `RestClient` that reads only that slot, its gates and list cache ([`Service`]) and
//! the reading of its last probe, so nothing of one account can reach another.
//!
//! The states: `checking` (not probed yet) · `signed-out` (no token saved, or Jira refused it) ·
//! `connected` (site + user) · `error` (the probe failed otherwise). A reading is kept for the
//! process and taken again by `jira_test`, by connect / disconnect, when Jira is turned back on,
//! and after any call of **this** connection that comes back with an auth failure.

use super::client::Whoami;
use super::credentials::{CredentialSlot, Credentials, SavedConnection};
use super::named_client::NamedClient;
use super::rest::{Http, RestClient};
use super::tickets::Service;
use super::{ConnectionState, JiraConnection, Transport, UserRef};
use crate::ipc::{AppError, ErrorCode};
use serde_json::{json, Map, Value};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// FR-9: the error says whose it is — the label in its message, the id in its detail, whatever
/// the detail already held. An error already named is left as it is.
pub fn named(c: &SavedConnection, mut e: AppError) -> AppError {
    if c.id.is_empty() {
        return e;
    }
    let mut detail = match e.detail.take() {
        Some(Value::Object(m)) => m,
        Some(other) => Map::from_iter([("detail".to_string(), other)]),
        None => Map::new(),
    };
    if !detail.contains_key("connectionId") {
        detail.insert("connectionId".into(), json!(c.id));
        e.message = format!("{}: {}", c.label, e.message);
    }
    e.detail = Some(Value::Object(detail));
    e
}

/// FR-4: an auth failure makes the last reading stale and calls for a re-probe — except Jira
/// turned off in Settings (FR-11b), where no Jira request may be made at all.
pub fn should_reprobe(e: &AppError) -> bool {
    let disabled = e
        .detail
        .as_ref()
        .and_then(|d| d.get("disabled"))
        .and_then(|d| d.as_bool())
        == Some(true);
    !disabled && e.code == ErrorCode::JiraNotConnected
}

/// What a probe said.
#[derive(Clone)]
struct Reading {
    state: ConnectionState,
    user: Option<UserRef>,
    error: Option<AppError>,
    checked_at: i64,
}

struct Live {
    saved: SavedConnection,
    /// `None` while `checking`.
    reading: Option<Reading>,
    /// Counts credential changes: a probe that began before one says nothing about the new ones.
    revision: u64,
    last_checked: i64,
    removed: bool,
}

impl Live {
    /// `checkedAt` only ever grows, so the frontend can tell the fresher of two readings.
    fn record(&mut self, result: Result<Whoami, AppError>) {
        self.last_checked = now_ms().max(self.last_checked + 1);
        let (state, user, error) = match result {
            Ok(w) => (ConnectionState::Connected, w.user, None),
            Err(e) if e.code == ErrorCode::JiraNotConnected => {
                // A saved token Jira refused: say why (*reconnect*). No token: nothing to say.
                let why = self.saved.token_saved_at.is_some().then_some(e);
                (ConnectionState::SignedOut, None, why)
            }
            Err(e) => (ConnectionState::Error, None, Some(e)),
        };
        self.reading = Some(Reading {
            state,
            user,
            error,
            checked_at: self.last_checked,
        });
    }

    fn view(&self) -> JiraConnection {
        let r = self.reading.clone();
        JiraConnection {
            id: self.saved.id.clone(),
            label: self.saved.label.clone(),
            state: r.as_ref().map_or(ConnectionState::Checking, |r| r.state),
            transport: Transport::Rest,
            site: self.saved.site.clone(),
            email: self.saved.email.clone(),
            token_saved_at: self.saved.token_saved_at,
            user: r.as_ref().and_then(|r| r.user.clone()),
            checked_at: r.as_ref().map_or(0, |r| r.checked_at),
            error: r.and_then(|r| r.error),
        }
    }
}

pub struct Connection {
    live: Arc<Mutex<Live>>,
    slot: Arc<CredentialSlot>,
    /// One probe at a time (JT FR-5), held across the request.
    probing: Mutex<()>,
    pub service: Service,
}

impl Connection {
    pub fn new(http: Arc<dyn Http>, saved: SavedConnection, token: Option<String>) -> Self {
        let slot = Arc::new(CredentialSlot::default());
        slot.set(token.map(|token| Credentials {
            site: saved.site.clone(),
            email: saved.email.clone(),
            token,
        }));
        let mut live = Live {
            saved,
            reading: None,
            revision: 0,
            last_checked: 0,
            removed: false,
        };
        if slot.get().is_none() {
            live.record(Err(signed_out())); // nothing to ask Jira
        }
        let site = live.saved.site.clone();
        let live = Arc::new(Mutex::new(live));
        let client = NamedClient {
            inner: RestClient::new(Box::new(http), slot.clone()),
            name: Box::new({
                let live = live.clone();
                move |e| named(&lock(&live).saved, e)
            }),
        };
        Connection {
            service: Service::new(Box::new(client), &site),
            live,
            slot,
            probing: Mutex::new(()),
        }
    }

    /// No account is saved: what a path that needs one gets, so it answers `JIRA_NOT_CONNECTED`
    /// without a request.
    pub fn nobody(http: Arc<dyn Http>) -> Self {
        let saved = SavedConnection {
            id: String::new(),
            label: String::new(),
            site: String::new(),
            email: String::new(),
            token_saved_at: None,
        };
        Connection::new(http, saved, None)
    }

    fn live(&self) -> MutexGuard<'_, Live> {
        lock(&self.live)
    }

    pub fn saved(&self) -> SavedConnection {
        self.live().saved.clone()
    }

    pub fn id(&self) -> String {
        self.live().saved.id.clone()
    }

    /// The site its requests go to, for good; empty when there is no account ([`Self::nobody`]).
    pub fn site(&self) -> String {
        self.live().saved.site.clone()
    }

    /// The contract's `JiraConnection`, as of the last reading.
    pub fn view(&self) -> JiraConnection {
        self.live().view()
    }

    /// No query would be answered: there is no token, or Jira refused the one there is
    /// (jira-multi-account FR-31). The error says which.
    pub fn unusable(&self) -> Option<AppError> {
        let live = self.live();
        let gone = || named(&live.saved, signed_out());
        match &live.reading {
            Some(r) if r.state == ConnectionState::SignedOut => {
                Some(r.error.clone().unwrap_or_else(gone))
            }
            _ => self.slot.get().is_none().then(gone),
        }
    }

    pub fn named(&self, e: AppError) -> AppError {
        named(&self.saved(), e)
    }

    pub fn set_label(&self, label: String) {
        self.live().saved.label = label;
    }

    /// `jira_connect`: the token just saved, and what Jira answered to it.
    pub fn signed_in(&self, creds: Credentials, saved_at: i64, whoami: Whoami) {
        let mut live = self.live();
        self.slot.set(Some(creds));
        live.saved.token_saved_at = Some(saved_at);
        live.revision += 1;
        live.record(Ok(whoami));
        self.service.cache.clear();
    }

    /// The token file is gone (disconnect, remove): no request starts from here on.
    pub fn signed_out(&self) {
        let mut live = self.live();
        self.slot.set(None);
        live.saved.token_saved_at = None;
        live.revision += 1;
        live.record(Err(signed_out()));
        self.service.cache.clear();
    }

    /// Out of the registry: a probe still running has nobody to tell.
    pub fn removed(&self) {
        self.live().removed = true;
    }

    /// One probe. Its result is dropped when the credentials changed meanwhile. `None` once removed.
    fn run(&self) -> Option<JiraConnection> {
        let before = self.live().revision;
        let result = self.service.client.whoami();
        let mut live = self.live();
        if live.removed {
            return None;
        }
        if live.revision == before {
            live.record(result);
        }
        Some(live.view())
    }

    /// `jira_test`: probes now, after any probe already in flight.
    pub fn probe(&self) -> Option<JiraConnection> {
        let _one = lock(&self.probing);
        self.run()
    }

    pub fn is_checking(&self) -> bool {
        self.live().reading.is_none()
    }

    /// `jira_status`: the first probe. `None` when there is a reading already, or a probe is
    /// running — that one reports.
    pub fn first_probe(&self) -> Option<JiraConnection> {
        let _one = self.try_probing()?;
        if self.is_checking() {
            self.run()
        } else {
            None
        }
    }

    /// After an auth failure. `None` when a probe is already running (it refreshes the state) or
    /// no token is saved (it is known to be signed out).
    pub fn reprobe_if_idle(&self) -> Option<JiraConnection> {
        let _one = self.try_probing()?;
        self.slot.get()?;
        self.run()
    }

    fn try_probing(&self) -> Option<MutexGuard<'_, ()>> {
        match self.probing.try_lock() {
            Ok(g) => Some(g),
            Err(TryLockError::Poisoned(p)) => Some(p.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn signed_out() -> AppError {
    AppError::new(ErrorCode::JiraNotConnected, "Disconnected.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::{creds, Sites};

    fn saved(token_saved_at: Option<i64>) -> SavedConnection {
        SavedConnection {
            id: "c1".into(),
            label: "acme".into(),
            site: "acme.atlassian.net".into(),
            email: "me@example.com".into(),
            token_saved_at,
        }
    }

    fn connection(sites: &Arc<Sites>) -> Connection {
        Connection::new(sites.clone(), saved(Some(3)), Some("tok".into()))
    }

    fn mine() -> Credentials {
        creds("acme.atlassian.net", "me@example.com", "tok")
    }

    #[test]
    fn each_probe_outcome_maps_to_its_state() {
        let sites = Arc::new(Sites::default());
        sites.accept(&mine());
        let c = connection(&sites);
        let v = c.view();
        assert_eq!(v.state, ConnectionState::Checking);
        assert_eq!(v.checked_at, 0);

        let ok = c.probe().unwrap();
        assert_eq!(ok.state, ConnectionState::Connected);
        assert_eq!(ok.user.unwrap().display_name, "Antoine G.");
        assert_eq!((ok.id.as_str(), ok.label.as_str()), ("c1", "acme"));
        assert_eq!(ok.site, "acme.atlassian.net");
        assert_eq!(ok.token_saved_at, Some(3));

        // A saved token Jira refuses: signed out, with the reason and the date kept.
        sites.revoke(&mine());
        let out = c.probe().unwrap();
        assert_eq!(out.state, ConnectionState::SignedOut);
        assert_eq!(out.token_saved_at, Some(3));
        assert!(out.user.is_none());
        assert_eq!(out.error.unwrap().detail.unwrap()["connectionId"], "c1");
        assert!(out.checked_at > ok.checked_at);

        sites.take_down("acme.atlassian.net");
        let e = c.probe().unwrap();
        assert_eq!(e.state, ConnectionState::Error);
        assert_eq!(e.error.unwrap().code, ErrorCode::JiraUnreachable);
    }

    #[test]
    fn without_a_token_it_is_signed_out_at_once_and_asks_nothing() {
        let sites = Arc::new(Sites::default());
        let c = Connection::new(sites.clone(), saved(None), None);
        let v = c.view();
        assert_eq!(v.state, ConnectionState::SignedOut);
        assert!(v.error.is_none());
        assert!(v.checked_at > 0);
        assert!(c.first_probe().is_none());
        assert!(c.reprobe_if_idle().is_none());
        let e = c.service.client.projects().unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraNotConnected);
        assert_eq!(sites.requests(), 0);
    }

    #[test]
    fn turned_off_never_reprobes_and_real_auth_failures_do() {
        let e = |code| AppError::new(code, "x");
        assert!(!should_reprobe(&crate::jira::tickets::not_enabled()));
        assert!(should_reprobe(&e(ErrorCode::JiraNotConnected)));
        assert!(!should_reprobe(&e(ErrorCode::JiraUnreachable)));
    }

    #[test]
    fn concurrent_first_probes_ask_once_and_a_running_one_is_not_doubled() {
        let sites = Arc::new(Sites::default());
        sites.accept(&mine());
        let c = Arc::new(connection(&sites));
        {
            let _running = c.probing.lock().unwrap();
            assert!(c.first_probe().is_none());
            assert!(c.reprobe_if_idle().is_none());
        }
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let c = c.clone();
                std::thread::spawn(move || c.first_probe().is_some())
            })
            .collect();
        let reported = threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .filter(|r| *r)
            .count();
        assert_eq!(reported, 1);
        assert_eq!(sites.requests(), 1);
        assert!(c.reprobe_if_idle().is_some());
        assert_eq!(sites.requests(), 2);
    }

    /// Answers, after doing something else to the connection meanwhile.
    struct Meanwhile(Mutex<Option<Box<dyn FnOnce() + Send>>>);
    impl Http for Meanwhile {
        fn send(
            &self,
            _: &crate::jira::rest::HttpRequest,
        ) -> Result<crate::jira::rest::HttpResponse, crate::jira::rest::TransportFailure> {
            if let Some(f) = self.0.lock().unwrap().take() {
                f();
            }
            Ok(crate::jira::rest::HttpResponse {
                status: 200,
                body: br#"{"accountId":"a1"}"#.to_vec(),
                ..Default::default()
            })
        }
    }

    #[test]
    fn a_probe_overtaken_by_a_disconnect_or_a_remove_changes_nothing() {
        let http = Arc::new(Meanwhile(Mutex::new(None)));
        let c = Arc::new(Connection::new(
            http.clone(),
            saved(Some(3)),
            Some("tok".into()),
        ));
        let during = |f: fn(&Connection)| {
            let c = c.clone();
            *http.0.lock().unwrap() = Some(Box::new(move || f(&c)));
        };
        during(|c| c.signed_out());
        assert_eq!(c.probe().unwrap().state, ConnectionState::SignedOut);
        c.signed_in(
            mine(),
            4,
            Whoami {
                site: None,
                user: None,
            },
        );
        during(|c| c.removed());
        assert!(c.probe().is_none());
    }

    #[test]
    fn errors_name_the_connection() {
        let c = saved(Some(3));
        let e = AppError::with_detail(
            ErrorCode::JiraNotConnected,
            "Jira refused the saved token.",
            json!({ "status": 401 }),
        );
        let once = named(&c, e);
        assert_eq!(once.message, "acme: Jira refused the saved token.");
        assert_eq!(
            once.detail,
            Some(json!({ "status": 401, "connectionId": "c1" }))
        );
        assert_eq!(named(&c, once.clone()), once);

        // With every verb, through the connection's own client.
        let c = connection(&Arc::new(Sites::default()));
        let client = c.service.client.as_ref();
        for e in [
            client.whoami().unwrap_err(),
            client.projects().unwrap_err(),
            client.search("x", 1).unwrap_err(),
            client.issue("1").unwrap_err(),
            client.comments("1", 1).unwrap_err(),
            client.transitions("1").unwrap_err(),
            client.transition("1", "2").unwrap_err(),
            client.add_comment("1", "x").unwrap_err(),
            client.add_worklog("1", 60, 0).unwrap_err(),
            client.changelog("1", 0).unwrap_err(),
        ] {
            assert!(e.message.starts_with("acme: "), "{}", e.message);
            assert_eq!(e.detail.unwrap()["connectionId"], "c1");
        }
    }
}
