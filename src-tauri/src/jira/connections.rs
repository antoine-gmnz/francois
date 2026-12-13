//! jira-multi-account FR-1 – FR-8: every connection at run time, and the operations that change
//! the registry — connect, disconnect, remove, rename. Nothing here knows Tauri: the config
//! directory and the HTTP layer are given, so the rules are tested without either.
//!
//! One lock covers the list and its files. It is never held across a request to Jira.

use super::connection::{named, now_ms, Connection};
use super::credentials::{self, Credentials, SavedConnection, CONNECTIONS_MAX};
use super::rest::{Http, RestClient, UreqHttp};
use super::settings_file::{self, Accounts};
use super::{import, JiraConnectInput, JiraConnection};
use crate::ipc::{AppError, ErrorCode};
use serde_json::json;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

pub struct Connections {
    http: Arc<dyn Http>,
    list: Mutex<Loaded>,
    nobody: Arc<Connection>,
}

#[derive(Default)]
struct Loaded {
    /// False until the registry was read — and for as long as it cannot be.
    done: bool,
    all: Vec<Arc<Connection>>,
}

impl Loaded {
    fn find(&self, id: &str) -> Result<Arc<Connection>, AppError> {
        self.all
            .iter()
            .find(|c| c.id() == id)
            .cloned()
            .ok_or_else(|| not_found(id))
    }

    fn saved(&self) -> Vec<SavedConnection> {
        self.all.iter().map(|c| c.saved()).collect()
    }

    fn accounts(&self, dir: &Path) -> Accounts {
        let all = self.saved();
        let old = import::old_entry(dir, &all).map(|c| c.id.clone());
        Accounts { all, old }
    }
}

pub fn not_found(id: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraConnectionNotFound,
        "This Jira account is no longer in Francois.",
        json!({ "connectionId": id }),
    )
}

/// What a `jira_connect` would change.
enum Target {
    Existing(Arc<Connection>),
    /// With the label asked for, checked.
    New(Option<String>),
}

impl Default for Connections {
    fn default() -> Self {
        Connections::new(Arc::new(UreqHttp::default()))
    }
}

impl Connections {
    pub fn new(http: Arc<dyn Http>) -> Self {
        Connections {
            nobody: Arc::new(Connection::nobody(http.clone())),
            http,
            list: Mutex::default(),
        }
    }

    /// The list, read from disk the first time (after FR-10's import; one that fails leaves its
    /// files for the next start). A registry that cannot be read is `INTERNAL`, tried again on
    /// the next call.
    fn open(&self, dir: &Path) -> Result<MutexGuard<'_, Loaded>, AppError> {
        let mut list = self.list.lock().unwrap_or_else(|p| p.into_inner());
        if !list.done {
            let _ = import::run(dir);
            list.all = credentials::load(dir)?
                .into_iter()
                .map(|(c, token)| Arc::new(Connection::new(self.http.clone(), c, token)))
                .collect();
            list.done = true;
        }
        Ok(list)
    }

    /// Every connection, in registry order.
    pub fn all(&self, dir: &Path) -> Result<Vec<Arc<Connection>>, AppError> {
        Ok(self.open(dir)?.all.clone())
    }

    /// The registry, as `jira.json` is checked and written against it.
    pub fn accounts(&self, dir: &Path) -> Result<Accounts, AppError> {
        Ok(self.open(dir)?.accounts(dir))
    }

    pub fn find(&self, dir: &Path, id: &str) -> Result<Arc<Connection>, AppError> {
        self.open(dir)?.find(id)
    }

    /// FR-11: what every path that does not choose a connection yet uses. Without any, one that
    /// answers `JIRA_NOT_CONNECTED` and makes no request.
    pub fn first(&self, dir: &Path) -> Result<Arc<Connection>, AppError> {
        Ok(self
            .open(dir)?
            .all
            .first()
            .cloned()
            .unwrap_or_else(|| self.nobody.clone()))
    }

    /// FR-3: validates, probes `GET /myself` with the **candidate** credentials, and only then
    /// saves — into the connection named, into the one this (site, email) already has, or into a
    /// new one. Any error leaves files and connections as they were.
    pub fn connect(&self, dir: &Path, input: JiraConnectInput) -> Result<JiraConnection, AppError> {
        let JiraConnectInput {
            connection_id,
            label,
            site,
            email,
            token,
        } = input;
        let (id, label) = (connection_id.as_deref(), label.as_deref());
        if let Some(id) = id {
            self.find(dir, id)?;
        }
        let mut creds = credentials::from_input(&site, &email, &token)?;
        drop(token);
        let before = self
            .open(dir)
            .and_then(|list| target(&list, id, label, &creds))?;
        if let Target::Existing(c) = &before {
            creds.email = c.saved().email; // same account, as it was first written
        }
        let whoami = RestClient::probe_with(self.http.as_ref(), creds.clone()).map_err(|e| {
            let e = if e.code == ErrorCode::JiraNotConnected {
                // Nothing is saved yet: not *the saved token expired* but *these were refused*.
                AppError::new(
                    ErrorCode::JiraNotConnected,
                    "Jira refused this email and API token. Check both — and create the token without scopes.",
                )
            } else {
                e
            };
            match &before {
                Target::Existing(c) => c.named(e),
                Target::New(_) => e,
            }
        })?;

        // The list may have changed while Jira answered: decide again, then save.
        let mut list = self.open(dir)?;
        let now = now_ms();
        let saved = list.saved();
        match target(&list, id, label, &creds)? {
            Target::Existing(c) => {
                let this = c.saved();
                let mut next = saved.clone();
                for s in next.iter_mut().filter(|s| s.id == this.id) {
                    s.token_saved_at = Some(now);
                }
                store(dir, &saved, &next, &this.id, &creds).map_err(|e| c.named(e))?;
                c.signed_in(creds, now, whoami);
                Ok(c.view())
            }
            Target::New(label) => {
                let this = SavedConnection {
                    id: uuid::Uuid::new_v4().to_string(),
                    label: label.unwrap_or_else(|| {
                        credentials::default_label(&creds.site, &creds.email, &saved)
                    }),
                    site: creds.site.clone(),
                    email: creds.email.clone(),
                    token_saved_at: Some(now),
                };
                let mut next = saved.clone();
                next.push(this.clone());
                store(dir, &saved, &next, &this.id, &creds)?;
                let c = Connection::new(self.http.clone(), this, None);
                c.signed_in(creds, now, whoami);
                let view = c.view();
                list.all.push(Arc::new(c));
                Ok(view)
            }
        }
    }

    /// FR-7: the token is forgotten; the entry stays, to reconnect.
    pub fn disconnect(&self, dir: &Path, id: &str) -> Result<JiraConnection, AppError> {
        let list = self.open(dir)?;
        let c = list.find(id)?;
        forget_token(dir, &c)
            .and_then(|()| credentials::write_registry(dir, &list.saved()))
            .map_err(|e| c.named(e))?;
        Ok(c.view())
    }

    /// FR-8: its mappings and options first (`data` is where `jira.json` is), then its files.
    /// Stopped at any point before the entry goes, it can be done again. The old `<site>.token`
    /// goes with the token, before the entry: left behind without one, the next import would bring
    /// the account back.
    pub fn remove(&self, dir: &Path, data: &Path, id: &str) -> Result<(), AppError> {
        let mut list = self.open(dir)?;
        let c = list.find(id)?;
        credentials::read_registry(dir)
            .and_then(|_| settings_file::forget_connection(data, id, &list.accounts(dir)))
            .and_then(|()| forget_token(dir, &c))
            .and_then(|()| {
                let mut others = list.saved();
                others.retain(|s| s.id != id);
                credentials::write_registry(dir, &others)
            })
            .map_err(|e| c.named(e))?;
        c.removed();
        list.all.retain(|o| !Arc::ptr_eq(o, &c));
        import::forget(dir, &c.saved()).map_err(|e| c.named(e))
    }

    /// FR-4: the label, and nothing else.
    pub fn rename(&self, dir: &Path, id: &str, label: &str) -> Result<JiraConnection, AppError> {
        let list = self.open(dir)?;
        let c = list.find(id)?;
        let mut saved = list.saved();
        let others: Vec<&SavedConnection> = saved.iter().filter(|s| s.id != id).collect();
        let label = credentials::check_label(label, &others)?;
        for s in saved.iter_mut().filter(|s| s.id == id) {
            s.label = label.clone();
        }
        credentials::write_registry(dir, &saved).map_err(|e| c.named(e))?;
        c.set_label(label);
        Ok(c.view())
    }
}

/// FR-3's three cases. A connection never changes site or email: its tickets belong to that site.
fn target(
    list: &Loaded,
    id: Option<&str>,
    label: Option<&str>,
    creds: &Credentials,
) -> Result<Target, AppError> {
    if let Some(id) = id {
        let c = list.find(id)?;
        let saved = c.saved();
        let keeps = |field: &str| {
            let message = format!("This account keeps its {field}. Add another account instead.");
            Err(named(&saved, credentials::invalid(field, &message)))
        };
        return if saved.site != creds.site {
            keeps("site")
        } else if !credentials::same_email(&saved.email, &creds.email) {
            keeps("email")
        } else {
            Ok(Target::Existing(c))
        };
    }
    let saved = list.saved();
    if let Some(at) = saved
        .iter()
        .position(|c| c.is_account(&creds.site, &creds.email))
    {
        return Ok(Target::Existing(list.all[at].clone()));
    }
    if saved.len() >= CONNECTIONS_MAX {
        return Err(credentials::invalid(
            "connections",
            "Francois keeps at most 10 Jira accounts. Remove one first.",
        ));
    }
    let others: Vec<&SavedConnection> = saved.iter().collect();
    label
        .map(|l| credentials::check_label(l, &others))
        .transpose()
        .map(Target::New)
}

/// The registry first, then the token: a crash between the two leaves an entry without its
/// token, never a token no entry names. A token that cannot be written takes the entry back.
fn store(
    dir: &Path,
    before: &[SavedConnection],
    after: &[SavedConnection],
    id: &str,
    creds: &Credentials,
) -> Result<(), AppError> {
    credentials::write_registry(dir, after)?;
    credentials::write_token(dir, id, &creds.token).inspect_err(|_| {
        let _ = credentials::write_registry(dir, before);
        if !before.iter().any(|c| c.id == id) {
            let _ = credentials::delete_token(dir, id);
        }
    })
}

/// Both token files, then the slot — so even when the registry write after this fails, no
/// request starts with a token the user asked to forget.
fn forget_token(dir: &Path, c: &Connection) -> Result<(), AppError> {
    credentials::read_registry(dir)?;
    let saved = c.saved();
    import::forget_token(dir, &saved)?;
    credentials::delete_token(dir, &saved.id)?;
    c.signed_out();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::rest::basic_auth;
    use crate::jira::testutil::{creds, input, mapped, Sites, Tmp};
    use crate::jira::{load_settings, JiraConnectionOptions, JiraSettings};
    use crate::jira::{ConnectionState, JiraEvent};
    use std::path::PathBuf;

    const ME: &str = "me@example.com";
    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";

    fn registry(dir: &Path) -> PathBuf {
        dir.join("jira/connections.json")
    }

    fn token_file(dir: &Path, id: &str) -> Option<String> {
        std::fs::read_to_string(dir.join(format!("jira/{id}.token"))).ok()
    }

    /// The old version's two files.
    fn old_files(dir: &Path, site: &str, saved_at: i64, token: &str) {
        std::fs::create_dir_all(dir.join("jira")).unwrap();
        let meta = json!({ "site": site, "email": ME, "tokenSavedAt": saved_at });
        std::fs::write(dir.join("jira/connection.json"), meta.to_string()).unwrap();
        std::fs::write(dir.join(format!("jira/{site}.token")), token).unwrap();
    }

    struct Setup {
        dir: Tmp,
        sites: Arc<Sites>,
        all: Connections,
    }

    /// Jira accepts `tok-a` on A and `tok-b` on B.
    fn setup() -> Setup {
        let sites = Arc::new(Sites::default());
        sites.accept(&creds(A, ME, "tok-a"));
        sites.accept(&creds(B, ME, "tok-b"));
        Setup {
            dir: Tmp::new(),
            all: Connections::new(sites.clone()),
            sites,
        }
    }

    impl Setup {
        fn path(&self) -> &Path {
            self.dir.path()
        }
        fn try_connect(
            &self,
            site: &str,
            email: &str,
            token: &str,
        ) -> Result<JiraConnection, AppError> {
            self.all.connect(self.path(), input(site, email, token))
        }
        fn connect(&self, site: &str, email: &str, token: &str) -> JiraConnection {
            self.try_connect(site, email, token).unwrap()
        }
        fn both(&self) -> (JiraConnection, JiraConnection) {
            (
                self.connect("acme", ME, "tok-a"),
                self.connect("client-b", ME, "tok-b"),
            )
        }
        fn views(&self) -> Vec<JiraConnection> {
            let all = self.all.all(self.path()).unwrap();
            all.iter().map(|c| c.view()).collect()
        }
        /// As after a restart: the same files, nothing in memory.
        fn restarted(&self) -> Connections {
            Connections::new(self.sites.clone())
        }
    }

    fn field(r: Result<JiraConnection, AppError>) -> serde_json::Value {
        r.unwrap_err().detail.unwrap()["field"].clone()
    }

    #[test]
    fn adding_b_leaves_a_untouched() {
        let s = setup();
        let a = s.connect("acme", ME, "tok-a");
        assert_eq!(a.state, ConnectionState::Connected);
        assert_eq!((a.site.as_str(), a.email.as_str()), (A, ME));
        assert_eq!(a.label, "acme");
        let b = s.connect("client-b", ME, "tok-b");
        assert_ne!(a.id, b.id);
        assert_eq!(s.views(), vec![a.clone(), b.clone()]);
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a");
        assert_eq!(token_file(s.path(), &b.id).unwrap(), "tok-b");

        // And after a restart, both are there, not probed yet.
        let again = s.restarted().all(s.path()).unwrap();
        let ids: Vec<_> = again.iter().map(|c| c.id()).collect();
        assert_eq!(ids, vec![a.id, b.id]);
        assert_eq!(again[0].view().state, ConnectionState::Checking);
        assert_eq!(again[0].view().token_saved_at, a.token_saved_at);
    }

    #[test]
    fn two_accounts_of_one_site_coexist() {
        let s = setup();
        let other = "other@example.com";
        s.sites.accept(&creds(A, other, "tok-o"));
        let a = s.connect("acme", ME, "tok-a");
        let o = s.connect("acme", other, "tok-o");
        assert_ne!(a.id, o.id);
        assert_eq!(o.label, format!("acme · {other}"));
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a");
        assert_eq!(token_file(s.path(), &o.id).unwrap(), "tok-o");
        assert_eq!(s.views()[0], a);
    }

    #[test]
    fn a_known_site_and_email_replaces_its_token() {
        let s = setup();
        let (a, b) = s.both();
        s.sites.accept(&creds(A, ME, "tok-a2"));
        let mut again = input("https://ACME.atlassian.net/", "Me@Example.com", "tok-a2");
        again.label = Some("ignored".into());
        let r = s.all.connect(s.path(), again).unwrap();
        assert_eq!((r.id.as_str(), r.label.as_str()), (a.id.as_str(), "acme"));
        assert_eq!(r.email, ME);
        assert!(r.checked_at > a.checked_at);
        assert_eq!(s.views().len(), 2);
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a2");
        assert_eq!(s.views()[1], b);

        // By id, the same.
        s.sites.accept(&creds(A, ME, "tok-a3"));
        let mut by_id = input(A, ME, "tok-a3");
        by_id.connection_id = Some(a.id.clone());
        assert_eq!(s.all.connect(s.path(), by_id).unwrap().id, a.id);
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a3");
    }

    #[test]
    fn a_connection_never_changes_site() {
        let s = setup();
        let (a, _) = s.both();
        let seen = s.sites.requests();
        for (site, email, wrong) in [(B, ME, "site"), (A, "x@example.com", "email")] {
            let mut i = input(site, email, "tok-b");
            i.connection_id = Some(a.id.clone());
            assert_eq!(field(s.all.connect(s.path(), i)), wrong);
        }
        let mut gone = input(A, ME, "tok-a");
        gone.connection_id = Some("nope".into());
        let e = s.all.connect(s.path(), gone).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        assert_eq!(s.sites.requests(), seen);
        assert_eq!(s.views()[0], a);
    }

    #[test]
    fn refused_or_unreachable_credentials_save_nothing() {
        let s = setup();
        let (a, b) = s.both();
        let before = std::fs::read(registry(s.path())).unwrap();
        // A known account: the error names it. A new one: there is nothing to name.
        let e = s.try_connect(A, ME, "bad-token").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraNotConnected);
        let want = "acme: Jira refused this email and API token";
        assert!(e.message.starts_with(want), "{}", e.message);
        assert_eq!(e.detail.unwrap()["connectionId"], a.id.as_str());
        let e = s.try_connect("third", ME, "bad-token").unwrap_err();
        assert_eq!(e.detail, None);
        s.sites.take_down("fourth.atlassian.net");
        let e = s.try_connect("fourth", ME, "bad-token").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraUnreachable);

        let seen = s.sites.requests();
        assert_eq!(field(s.try_connect(A, ME, "has space")), "token");
        assert_eq!(s.sites.requests(), seen);

        assert_eq!(s.views(), vec![a.clone(), b]);
        assert_eq!(std::fs::read(registry(s.path())).unwrap(), before);
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a");
    }

    #[test]
    fn a_token_that_cannot_be_written_takes_the_entry_back() {
        let s = setup();
        let a = s.connect("acme", ME, "tok-a");
        let before = std::fs::read(registry(s.path())).unwrap();
        // A directory where A's token file goes: the write fails, on every system.
        let path = s.path().join(format!("jira/{}.token", a.id));
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir_all(path.join("x")).unwrap();
        let e = s.try_connect(A, ME, "tok-a").unwrap_err();
        assert_eq!(e.code, ErrorCode::Internal);
        assert_eq!(std::fs::read(registry(s.path())).unwrap(), before);
        assert_eq!(s.views(), vec![a]);
    }

    #[test]
    fn an_eleventh_account_is_refused() {
        let s = setup();
        let entries: Vec<SavedConnection> = (0..CONNECTIONS_MAX)
            .map(|i| SavedConnection {
                id: uuid::Uuid::new_v4().to_string(),
                label: format!("s{i}"),
                site: format!("s{i}.atlassian.net"),
                email: ME.into(),
                token_saved_at: None,
            })
            .collect();
        credentials::write_registry(s.path(), &entries).unwrap();
        assert_eq!(field(s.try_connect(A, ME, "tok-a")), "connections");
        assert_eq!(s.sites.requests(), 0);
        assert_eq!(s.views().len(), CONNECTIONS_MAX);
    }

    #[test]
    fn rename_changes_the_label_only() {
        let s = setup();
        let (a, b) = s.both();
        let r = s.all.rename(s.path(), &a.id, " Agency ").unwrap();
        let want = JiraConnection {
            label: "Agency".into(),
            ..a.clone()
        };
        assert_eq!(r, want);
        assert_eq!(field(s.all.rename(s.path(), &b.id, "AGENCY")), "label");
        assert_eq!(field(s.all.rename(s.path(), &b.id, "")), "label");
        let mut taken = input("third", ME, "x");
        taken.label = Some("Agency".into());
        assert_eq!(field(s.all.connect(s.path(), taken)), "label");
        // Its own name in another case is not a duplicate.
        assert!(s.all.rename(s.path(), &a.id, "agency").is_ok());
        let e = s.all.rename(s.path(), "nope", "x").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        let saved = credentials::read_registry(s.path()).unwrap().unwrap();
        assert_eq!(saved[0].label, "agency");
        assert_eq!(saved[1].label, b.label);
        // The next error says the new name.
        s.sites.take_down(A);
        let c = s.all.find(s.path(), &a.id).unwrap();
        let e = c.service.client.projects().unwrap_err();
        assert!(e.message.starts_with("agency: "), "{}", e.message);
    }

    #[test]
    fn a_request_signed_for_a_never_reaches_b() {
        let s = setup();
        let (a, b) = s.both();
        s.sites.seen.lock().unwrap().clear();
        std::thread::scope(|scope| {
            for id in [&a.id, &b.id] {
                let s = &s;
                scope.spawn(move || {
                    let c = s.all.find(s.path(), id).unwrap();
                    for _ in 0..5 {
                        c.probe().unwrap();
                        c.service.client.search("x", 1).unwrap();
                        let _ = c.service.client.issue("1");
                        let _ = c.service.client.add_comment("1", "x");
                    }
                });
            }
        });
        let for_a = basic_auth(&creds(A, ME, "tok-a"));
        let for_b = basic_auth(&creds(B, ME, "tok-b"));
        let seen = s.sites.seen.lock().unwrap();
        assert_eq!(seen.len(), 40);
        for (host, signed) in seen.iter() {
            let want = if host == A { &for_a } else { &for_b };
            assert!(signed == want, "{host} got the other account's token");
        }
    }

    #[test]
    fn a_401_signs_out_its_connection_only() {
        let s = setup();
        let (a, b) = s.both();
        s.sites.revoke(&creds(A, ME, "tok-a"));
        let conn = s.all.find(s.path(), &a.id).unwrap();
        let e = conn.service.client.search("x", 1).unwrap_err();
        assert_eq!(e.detail.as_ref().unwrap()["connectionId"], a.id.as_str());
        assert!(crate::jira::connection::should_reprobe(&e));
        let out = conn.reprobe_if_idle().unwrap();
        assert_eq!(out.state, ConnectionState::SignedOut);
        assert_eq!(out.token_saved_at, a.token_saved_at);
        assert_eq!(s.views(), vec![out, b.clone()]);
        // B still answers.
        let other = s.all.find(s.path(), &b.id).unwrap();
        assert!(other.service.client.search("x", 1).is_ok());
    }

    #[test]
    fn disconnect_keeps_the_entry() {
        let s = setup();
        let (a, b) = s.both();
        let out = s.all.disconnect(s.path(), &a.id).unwrap();
        assert_eq!(out.state, ConnectionState::SignedOut);
        assert_eq!(out.token_saved_at, None);
        assert!(out.error.is_none());
        assert_eq!((out.id, out.label), (a.id.clone(), a.label.clone()));
        assert_eq!(token_file(s.path(), &a.id), None);
        assert_eq!(token_file(s.path(), &b.id).unwrap(), "tok-b");
        assert_eq!(s.views()[1], b);
        // No request starts.
        let seen = s.sites.requests();
        let conn = s.all.first(s.path()).unwrap();
        assert!(conn.service.client.projects().is_err());
        assert_eq!(s.sites.requests(), seen);
        // Reconnecting finds the same connection.
        assert_eq!(s.connect("acme", ME, "tok-a").id, a.id);
        let e = s.all.disconnect(s.path(), "nope").unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
    }

    #[test]
    fn the_old_connection_is_first_and_never_comes_back_once_forgotten() {
        let s = setup();
        old_files(s.path(), A, 42, "tok-a");
        let first = s.views().remove(0);
        assert_eq!((first.site.as_str(), first.token_saved_at), (A, Some(42)));
        assert_eq!(first.state, ConnectionState::Checking);
        let old_token = s.path().join(format!("jira/{A}.token"));
        let old_file = s.path().join("jira/connection.json");

        // The old file could not be deleted at import: Disconnect takes it too.
        std::fs::write(&old_token, "tok-a").unwrap();
        s.all.disconnect(s.path(), &first.id).unwrap();
        let after = s.restarted().all(s.path()).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].view().token_saved_at, None);

        // Another account of the same site does not touch it.
        let other = "other@example.com";
        s.sites.accept(&creds(A, other, "tok-o"));
        let o = s.connect("acme", other, "tok-o");
        std::fs::write(&old_token, "tok-a").unwrap();
        s.all.remove(s.path(), s.path(), &o.id).unwrap();
        assert!(old_token.exists() && old_file.exists());

        s.all.remove(s.path(), s.path(), &first.id).unwrap();
        assert!(!old_token.exists() && !old_file.exists());
        assert!(s.restarted().all(s.path()).unwrap().is_empty());
    }

    #[test]
    fn remove_resumes_when_interrupted() {
        let s = setup();
        let (a, b) = s.both();
        let conn = s.all.find(s.path(), &a.id).unwrap();
        // Stopped after the token: the entry is still there, signed out.
        forget_token(s.path(), &conn).unwrap();
        let again = s.restarted();
        assert_eq!(again.all(s.path()).unwrap().len(), 2);
        again.remove(s.path(), s.path(), &a.id).unwrap();
        let left = credentials::read_registry(s.path()).unwrap().unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, b.id);
        assert_eq!(token_file(s.path(), &b.id).unwrap(), "tok-b");

        // In the running app: gone from the list, and a probe still out has nobody to tell.
        s.all.remove(s.path(), s.path(), &a.id).unwrap();
        assert_eq!(s.views(), vec![b]);
        assert!(conn.probe().is_none());
        let e = s.all.remove(s.path(), s.path(), &a.id).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        // Added again, it is another connection.
        assert_ne!(s.connect("acme", ME, "tok-a").id, a.id);
    }

    /// Two accounts, `ORB` mapped with A and `WEB` with B, both with their own options.
    fn mapped_both(s: &Setup) -> (JiraConnection, JiraConnection, JiraSettings) {
        let (a, b) = s.both();
        let options = |id: &str, status: &str| JiraConnectionOptions {
            connection_id: id.into(),
            start_status: Some(status.into()),
            ..JiraConnectionOptions::default()
        };
        let settings = JiraSettings {
            mappings: vec![mapped(&a.id, "ORB", "p1"), mapped(&b.id, "WEB", "p2")],
            connections: vec![options(&a.id, "En cours"), options(&b.id, "Doing")],
            ..JiraSettings::default()
        };
        let who = s.all.accounts(s.path()).unwrap();
        settings_file::save_settings(s.path(), &settings, &who).unwrap();
        (a, b, settings)
    }

    /// jira-multi-account FR-22: Remove takes its mappings and options, Disconnect none.
    #[test]
    fn remove_takes_its_mappings_first_and_disconnect_keeps_them() {
        let s = setup();
        let (a, b, settings) = mapped_both(&s);
        let saved = || load_settings(s.path()).unwrap();
        s.all.disconnect(s.path(), &a.id).unwrap();
        assert_eq!(saved(), settings);

        // Its mappings cannot be deleted: nothing else goes either.
        let file = s.path().join("jira.json");
        let good = std::fs::read(&file).unwrap();
        std::fs::write(&file, "garbage").unwrap();
        let e = s.all.remove(s.path(), s.path(), &b.id).unwrap_err();
        assert_eq!(e.code, ErrorCode::Internal);
        assert_eq!(e.detail.unwrap()["connectionId"], b.id.as_str());
        assert_eq!(token_file(s.path(), &b.id).unwrap(), "tok-b");
        assert_eq!(s.views().len(), 2);
        std::fs::write(&file, good).unwrap();

        s.all.remove(s.path(), s.path(), &a.id).unwrap();
        let left = saved();
        assert_eq!(left.mappings, vec![mapped(&b.id, "WEB", "p2")]);
        assert_eq!(left.connections, vec![settings.connections[1].clone()]);
    }

    /// jira-multi-account FR-10 / FR-27: which account an older version's rows are of.
    #[test]
    fn the_accounts_say_which_one_is_the_old_connection() {
        let s = setup();
        s.connect("client-b", ME, "tok-b");
        assert_eq!(s.all.accounts(s.path()).unwrap().old, None);
        old_files(s.path(), A, 42, "tok-a");
        let again = s.restarted().accounts(s.path()).unwrap();
        assert_eq!(again.all.len(), 2);
        assert_eq!(again.old.as_ref(), Some(&again.all[0].id));
        assert_eq!(again.all[0].site, A);
    }

    /// jira-multi-account FR-23: each account's own client, over the keys mapped with it.
    #[test]
    fn projects_are_read_with_their_connection() {
        let s = setup();
        let (a, b, settings) = mapped_both(&s);
        for (c, site, token, key) in [(&a, A, "tok-a", "ORB"), (&b, B, "tok-b", "WEB")] {
            let conn = s.all.find(s.path(), &c.id).unwrap();
            let own = settings.for_connection(&c.id);
            s.sites.seen.lock().unwrap().clear();
            conn.service.projects(&own).unwrap();
            let statuses = conn.service.statuses(&own).unwrap().by_project;
            assert_eq!(statuses.keys().collect::<Vec<_>>(), vec![key]);
            let signed = basic_auth(&creds(site, ME, token));
            let seen = s.sites.seen.lock().unwrap();
            assert_eq!(seen.len(), 2);
            assert!(seen
                .iter()
                .all(|r| *r == (site.to_string(), signed.clone())));
        }
    }

    /// jira-multi-account FR-25: what `commands::first_account` gives a path that does not choose
    /// its connection — a ticket mapped with B is not mapped there, even on A's own site.
    #[test]
    fn unconverted_paths_see_the_first_connection() {
        use crate::jira::{writes, WriteReason};
        let s = setup();
        let (a, _, settings) = mapped_both(&s);
        let first = s.all.first(s.path()).unwrap();
        assert_eq!(first.id(), a.id);
        let own = settings.for_connection(&first.id()).for_ticket(A, Some(A));
        assert_eq!(own.mapped_keys(), vec!["ORB"]);
        assert_eq!(own.start_status.as_deref(), Some("En cours"));
        let seen = s.sites.requests();
        let target = writes::Target {
            issue_id: "1",
            issue_key: "WEB-1",
        };
        let client = first.service.client.as_ref();
        let r = writes::start_transition(client, &own, &target, true, 1);
        assert_eq!(r.reason, Some(WriteReason::NotMapped));
        assert_eq!(s.sites.requests(), seen);
    }

    /// jira-multi-account FR-26: *Turn off* is for every connection, and no re-probe follows.
    #[test]
    fn off_makes_no_request() {
        use crate::jira::connection::should_reprobe;
        use crate::jira::list::{plan, ListInput};
        let s = setup();
        let (a, b, mut settings) = mapped_both(&s);
        settings.enabled = false;
        let seen = s.sites.requests();
        let all = s.all.all(s.path()).unwrap();
        let mut said = vec![plan(&settings, &all, &ListInput::default()).err().unwrap()];
        for id in [&a.id, &b.id] {
            let own = settings.for_connection(id);
            let service = &s.all.find(s.path(), id).unwrap().service;
            said.push(service.projects(&own).unwrap_err());
            said.push(service.statuses(&own).unwrap_err());
        }
        for e in said {
            assert_eq!(e.code, ErrorCode::JiraNotConnected);
            assert!(!should_reprobe(&e));
            assert_eq!(e.detail.unwrap()["disabled"], true);
        }
        assert_eq!(s.sites.requests(), seen);
    }

    #[test]
    fn without_any_account_the_first_answers_not_connected() {
        let s = setup();
        let e = s
            .all
            .first(s.path())
            .unwrap()
            .service
            .client
            .projects()
            .unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraNotConnected);
        assert_eq!(e.detail, None);
        assert_eq!(s.sites.requests(), 0);
        assert!(!registry(s.path()).exists());
    }

    #[test]
    fn an_unreadable_registry_is_internal_everywhere_and_stays() {
        let s = setup();
        let a = s.connect("acme", ME, "tok-a");
        std::fs::write(registry(s.path()), "garbage").unwrap();
        let all = s.restarted();
        let internal = |e: AppError| assert_eq!(e.code, ErrorCode::Internal);
        internal(all.all(s.path()).err().unwrap());
        internal(all.first(s.path()).err().unwrap());
        internal(all.connect(s.path(), input(B, ME, "tok-b")).unwrap_err());
        internal(all.remove(s.path(), s.path(), &a.id).unwrap_err());
        // Broken while the app runs: nothing is deleted either.
        internal(s.all.disconnect(s.path(), &a.id).unwrap_err());
        assert_eq!(token_file(s.path(), &a.id).unwrap(), "tok-a");
        let raw = std::fs::read_to_string(registry(s.path())).unwrap();
        assert_eq!(raw, "garbage");
    }

    #[test]
    fn no_token_in_answers_events_or_errors() {
        let s = setup();
        let mut said = Vec::new();
        let (a, b) = s.both();
        for connection in [a.clone(), b.clone()] {
            said.push(serde_json::to_string(&connection).unwrap());
            said.push(serde_json::to_string(&JiraEvent::Connection { connection }).unwrap());
        }
        let mut fail = |r: Result<JiraConnection, AppError>| {
            let e = r.unwrap_err();
            said.push(format!("{e:?}"));
            said.push(serde_json::to_string(&e).unwrap());
        };
        fail(s.try_connect(A, ME, "tok-refused"));
        fail(s.try_connect(A, ME, "tok- spaced"));
        s.sites.take_down(B);
        fail(s.try_connect(B, ME, "tok-offline"));
        s.sites.revoke(&creds(A, ME, "tok-a"));
        for id in [&a.id, &b.id] {
            let v = s.all.find(s.path(), id).unwrap().probe().unwrap();
            assert!(v.error.is_some());
            said.push(serde_json::to_string(&v).unwrap());
        }
        said.push(std::fs::read_to_string(registry(s.path())).unwrap());
        let signed = basic_auth(&creds(A, ME, "tok-a"));
        let encoded = signed.strip_prefix("Basic ").unwrap();
        for text in &said {
            assert!(!text.contains("tok-"), "{text}");
            assert!(!text.contains(encoded), "{text}");
        }
    }
}
