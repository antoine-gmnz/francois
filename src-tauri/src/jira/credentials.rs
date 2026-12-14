//! jira-multi-account FR-1 / FR-2 / FR-4: the registry of saved connections and their API tokens.
//! `<config>/jira/connections.json` holds `{ id, label, site, email, tokenSavedAt }` for each, in
//! the order they were added; each token lives alone in `<config>/jira/<id>.token`, written
//! user-only by `fs_util::write_user_only_file` (`0600` on unix, a user-only ACL on Windows).
//! Writing one connection's token touches no other file.
//!
//! A registry file that exists and cannot be read is an error everywhere and is never overwritten.
//!
//! The token is **write-only across IPC**: `Credentials` has no `Serialize` and a redacted
//! `Debug`, nothing in this module formats it into a message, and the only reader is `rest.rs`'s
//! Basic header.

use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub const DIR: &str = "jira";
pub const REGISTRY_FILE: &str = "connections.json";
const REGISTRY_VERSION: u32 = 1;
/// FR-1: the threads and probes connections own stay bounded.
pub const CONNECTIONS_MAX: usize = 10;
/// FR-4, in characters.
pub const LABEL_MAX: usize = 60;
const TOKEN_MAX: usize = 1024;
const EMAIL_MAX: usize = 254;

/// The site, email and token one request is signed with. Deliberately not `Debug`, not
/// `Serialize`, not `Clone`-able into anything that is.
#[derive(Clone, PartialEq)]
pub struct Credentials {
    pub site: String,
    pub email: String,
    pub token: String,
}

impl std::fmt::Debug for Credentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credentials")
            .field("site", &self.site)
            .field("email", &self.email)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// One registry entry. Never the token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: String,
    pub label: String,
    pub site: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_saved_at: Option<i64>,
}

impl SavedConnection {
    /// FR-3: the pair that is unique in the registry — site normalised, email without case.
    pub fn is_account(&self, site: &str, email: &str) -> bool {
        self.site == site && same_email(&self.email, email)
    }
}

pub fn same_email(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

#[derive(Serialize, Deserialize)]
struct Registry {
    version: u32,
    connections: Vec<SavedConnection>,
}

/// One connection's live credentials: its `RestClient` reads them for every request, and nothing
/// else holds them, so a request can only be signed for the site it goes to (FR-5).
#[derive(Default)]
pub struct CredentialSlot {
    creds: RwLock<Option<Credentials>>,
}

impl CredentialSlot {
    pub fn get(&self) -> Option<Credentials> {
        self.creds.read().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub fn set(&self, creds: Option<Credentials>) {
        *self.creds.write().unwrap_or_else(|p| p.into_inner()) = creds;
    }
}

pub(super) fn invalid(field: &str, message: &str) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// FR-3b: `acme` → `acme.atlassian.net`; `https://acme.atlassian.net/` → `acme.atlassian.net`.
/// `http://`, a port, a path, a query, user info or anything that is not a hostname is refused:
/// the result becomes both a URL host and a file name.
pub fn normalize_site(raw: &str) -> Result<String, AppError> {
    let bad = || invalid("site", "Enter your Jira site, like acme.atlassian.net.");
    let mut s = raw.trim().to_ascii_lowercase();
    if s.starts_with("http://") {
        return Err(invalid("site", "Jira is reached over https only."));
    }
    if let Some(rest) = s.strip_prefix("https://") {
        s = rest.to_string();
    }
    while s.ends_with('/') {
        s.pop();
    }
    if !s.contains('.') && !s.is_empty() {
        s.push_str(".atlassian.net");
    }
    let host_ok = !s.is_empty()
        && s.len() <= 253
        && s.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && s.split('.').count() >= 2;
    if host_ok {
        Ok(s)
    } else {
        Err(bad())
    }
}

pub fn validate_email(raw: &str) -> Result<String, AppError> {
    let s = raw.trim();
    let ok = !s.is_empty()
        && s.len() <= EMAIL_MAX
        && s.matches('@').count() == 1
        && !s.starts_with('@')
        && !s.ends_with('@')
        && !s.chars().any(|c| c.is_whitespace() || c.is_control());
    if ok {
        Ok(s.to_string())
    } else {
        Err(invalid(
            "email",
            "Enter the email of your Atlassian account.",
        ))
    }
}

pub fn validate_token(raw: &str) -> Result<String, AppError> {
    let s = raw.trim();
    let ok = !s.is_empty()
        && s.len() <= TOKEN_MAX
        && !s.chars().any(|c| c.is_whitespace() || c.is_control());
    if ok {
        Ok(s.to_string())
    } else {
        Err(invalid(
            "token",
            "Paste the API token exactly as Atlassian showed it.",
        ))
    }
}

/// All three, validated and normalised. Nothing is read or written here.
pub fn from_input(site: &str, email: &str, token: &str) -> Result<Credentials, AppError> {
    Ok(Credentials {
        site: normalize_site(site)?,
        email: validate_email(email)?,
        token: validate_token(token)?,
    })
}

// ---------- labels (FR-4) ----------

/// Trimmed, 1 to 60 characters, one line.
pub fn validate_label(raw: &str) -> Result<String, AppError> {
    let s = raw.trim();
    let line_break = |c: char| c.is_control() || c == '\u{2028}' || c == '\u{2029}';
    if s.is_empty() || s.chars().count() > LABEL_MAX || s.chars().any(line_break) {
        return Err(invalid(
            "label",
            "A name is 1 to 60 characters, on one line.",
        ));
    }
    Ok(s.to_string())
}

fn label_taken<'a>(label: &str, mut taken: impl Iterator<Item = &'a str>) -> bool {
    let wanted = label.to_lowercase();
    taken.any(|t| t.to_lowercase() == wanted)
}

/// [`validate_label`], and no entry of `others` has it already (ignoring case).
pub fn check_label(raw: &str, others: &[&SavedConnection]) -> Result<String, AppError> {
    let label = validate_label(raw)?;
    if label_taken(&label, others.iter().map(|c| c.label.as_str())) {
        return Err(invalid(
            "label",
            "Another Jira account already has this name.",
        ));
    }
    Ok(label)
}

/// `acme`, else `acme · <email>`, else that with `-2`, `-3`…
pub fn default_label(site: &str, email: &str, existing: &[SavedConnection]) -> String {
    let cut = |s: &str, max: usize| {
        s.chars()
            .take(max)
            .collect::<String>()
            .trim_end()
            .to_string()
    };
    let free = |l: &str| !label_taken(l, existing.iter().map(|c| c.label.as_str()));
    let name = site.strip_suffix(".atlassian.net").unwrap_or(site);
    let short = cut(name, LABEL_MAX);
    if free(&short) {
        return short;
    }
    let long = cut(&format!("{name} · {email}"), LABEL_MAX);
    if free(&long) {
        return long;
    }
    let mut n = 2;
    loop {
        let suffix = format!("-{n}");
        let label = format!("{}{suffix}", cut(&long, LABEL_MAX - suffix.len()));
        if free(&label) {
            return label;
        }
        n += 1;
    }
}

// ---------- files ----------

fn token_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(DIR).join(format!("{id}.token"))
}

fn registry_path(dir: &Path) -> PathBuf {
    dir.join(DIR).join(REGISTRY_FILE)
}

pub(super) fn internal(what: &str) -> AppError {
    // No path and no io error text: neither says anything a user can act on.
    AppError::new(
        ErrorCode::Internal,
        format!("Couldn't {what} the Jira connection on this machine."),
    )
}

fn unreadable() -> AppError {
    AppError::new(
        ErrorCode::Internal,
        "The list of Jira accounts on this machine cannot be read.",
    )
}

/// The entry's id names a file and its site names a host: both must still be what this module
/// writes, whoever edited the file.
fn is_valid_entry(c: &SavedConnection) -> bool {
    uuid::Uuid::parse_str(&c.id).is_ok_and(|u| u.to_string() == c.id)
        && normalize_site(&c.site).is_ok_and(|s| s == c.site)
        && validate_email(&c.email).is_ok_and(|e| e == c.email)
        && validate_label(&c.label).is_ok()
}

/// FR-1: the saved entries, in order. `None` when the file does not exist; `INTERNAL` when it
/// exists and is not a registry this build knows.
pub fn read_registry(dir: &Path) -> Result<Option<Vec<SavedConnection>>, AppError> {
    let raw = match std::fs::read(registry_path(dir)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(unreadable()),
    };
    let registry: Registry = serde_json::from_slice(&raw).map_err(|_| unreadable())?;
    let list = registry.connections;
    let unique = |i: usize| list[..i].iter().all(|c| c.id != list[i].id);
    let ok = registry.version == REGISTRY_VERSION
        && list.iter().all(is_valid_entry)
        && (0..list.len()).all(unique);
    if ok {
        Ok(Some(list))
    } else {
        Err(unreadable())
    }
}

/// Writes the whole registry atomically — unless the file there cannot be read (FR-1).
pub fn write_registry(dir: &Path, connections: &[SavedConnection]) -> Result<(), AppError> {
    read_registry(dir)?;
    let bytes = serde_json::to_vec_pretty(&Registry {
        version: REGISTRY_VERSION,
        connections: connections.to_vec(),
    })
    .map_err(|_| internal("save"))?;
    std::fs::create_dir_all(dir.join(DIR))
        .and_then(|()| crate::fs_util::write_atomic(&registry_path(dir), &bytes))
        .map_err(|_| internal("save"))
}

/// The saved token; `None` when its file is missing, unreadable or empty.
pub fn read_token(dir: &Path, id: &str) -> Option<String> {
    std::fs::read_to_string(token_path(dir, id))
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

pub fn write_token(dir: &Path, id: &str, token: &str) -> Result<(), AppError> {
    crate::fs_util::write_user_only_file(&token_path(dir, id), token.as_bytes())
        .map_err(|_| internal("save"))
}

pub fn delete_token(dir: &Path, id: &str) -> Result<(), AppError> {
    remove_file(&token_path(dir, id))
}

/// Deletes a file; one that is not there is already deleted.
pub(super) fn remove_file(path: &Path) -> Result<(), AppError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(internal("forget")),
    }
}

/// When a file was last written, epoch ms — the fallback for a token whose date was lost.
pub(super) fn modified_at(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64)
}

/// FR-2: the entries as they really are — `tokenSavedAt` is present exactly when the token is.
/// A missing file is an empty list.
pub fn load(dir: &Path) -> Result<Vec<(SavedConnection, Option<String>)>, AppError> {
    let list = read_registry(dir)?.unwrap_or_default();
    Ok(list
        .into_iter()
        .map(|mut c| {
            let token = read_token(dir, &c.id);
            c.token_saved_at = token.as_ref().map(|_| {
                c.token_saved_at
                    .unwrap_or_else(|| modified_at(&token_path(dir, &c.id)))
            });
            (c, token)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::Tmp;

    fn creds() -> Credentials {
        Credentials {
            site: "acme.atlassian.net".into(),
            email: "me@example.com".into(),
            token: "ATATT3xFfGF0-secret".into(),
        }
    }

    fn entry(label: &str, site: &str) -> SavedConnection {
        SavedConnection {
            id: uuid::Uuid::new_v4().to_string(),
            label: label.into(),
            site: site.into(),
            email: "me@example.com".into(),
            token_saved_at: Some(42),
        }
    }

    #[test]
    fn sites_normalise_to_a_bare_https_host() {
        for (input, want) in [
            ("acme", "acme.atlassian.net"),
            ("  Acme.Atlassian.net ", "acme.atlassian.net"),
            ("https://acme.atlassian.net/", "acme.atlassian.net"),
            ("https://jira.example.com", "jira.example.com"),
        ] {
            assert_eq!(normalize_site(input).unwrap(), want, "{input}");
        }
        for bad in [
            "",
            "http://acme.atlassian.net",
            "acme.atlassian.net:8443",
            "acme.atlassian.net/jira",
            "user@acme.atlassian.net",
            "acme.atlassian.net?x=1",
            "../etc",
            "-acme.atlassian.net",
            "acme..net",
        ] {
            let e = normalize_site(bad).unwrap_err();
            assert_eq!(e.code, ErrorCode::InvalidInput, "{bad}");
            assert_eq!(e.detail.unwrap()["field"], "site");
        }
    }

    #[test]
    fn email_and_token_are_shape_checked_and_errors_never_echo_the_token() {
        assert!(validate_email("me@example.com").is_ok());
        for bad in ["", "me", "a@b@c", "me @x.com", "@x.com"] {
            assert_eq!(
                validate_email(bad).unwrap_err().detail.unwrap()["field"],
                "email"
            );
        }
        assert_eq!(validate_token("  abc  ").unwrap(), "abc");
        let e = validate_token("has space-secret").unwrap_err();
        assert_eq!(e.detail.as_ref().unwrap()["field"], "token");
        assert!(!e.message.contains("secret"));
        assert!(validate_token(&"x".repeat(TOKEN_MAX + 1)).is_err());
    }

    #[test]
    fn debug_never_prints_the_token() {
        let s = format!("{:?}", creds());
        assert!(!s.contains("secret"));
        assert!(s.contains("<redacted>"));
    }

    #[test]
    fn registry_round_trips_and_is_never_overwritten_when_unreadable() {
        let dir = Tmp::new();
        assert_eq!(read_registry(dir.path()).unwrap(), None);
        assert!(load(dir.path()).unwrap().is_empty());
        let list = vec![
            entry("b", "b.atlassian.net"),
            entry("a", "acme.atlassian.net"),
        ];
        write_registry(dir.path(), &list).unwrap();
        assert_eq!(read_registry(dir.path()).unwrap().unwrap(), list);
        let path = dir.path().join("jira/connections.json");
        let raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(raw["connections"][0]["tokenSavedAt"], 42);

        let twice = entry("x", "x.atlassian.net");
        let with = |id: &str, site: &str| {
            json!({ "version": 1, "connections": [
                { "id": id, "label": "x", "site": site, "email": "me@example.com" }
            ] })
            .to_string()
        };
        let id = twice.id.as_str();
        for bad in [
            "not json".to_string(),
            "{}".to_string(),
            json!({ "version": 2, "connections": [] }).to_string(),
            json!({ "version": 1, "connections": [twice, twice] }).to_string(),
            with("../../x", "x.atlassian.net"),
            with(&id.to_uppercase(), "x.atlassian.net"),
            with(id, "../../x"),
        ] {
            std::fs::write(&path, &bad).unwrap();
            assert_eq!(
                read_registry(dir.path()).unwrap_err().code,
                ErrorCode::Internal,
                "{bad}"
            );
            assert!(write_registry(dir.path(), &list).is_err(), "{bad}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), bad);
        }
    }

    #[test]
    fn one_token_file_per_connection() {
        let dir = Tmp::new();
        let (a, b) = (
            entry("a", "acme.atlassian.net"),
            entry("b", "b.atlassian.net"),
        );
        write_registry(dir.path(), &[a.clone(), b.clone()]).unwrap();
        write_token(dir.path(), &a.id, "token-a").unwrap();
        write_token(dir.path(), &b.id, "token-b").unwrap();
        let path = dir.path().join(format!("jira/{}.token", a.id));
        assert_eq!(std::fs::read_to_string(path).unwrap(), "token-a");
        let raw = std::fs::read_to_string(dir.path().join("jira/connections.json")).unwrap();
        assert!(!raw.contains("token-a"));

        write_token(dir.path(), &b.id, "token-b2").unwrap();
        assert_eq!(read_token(dir.path(), &a.id).unwrap(), "token-a");
        delete_token(dir.path(), &b.id).unwrap();
        delete_token(dir.path(), &b.id).unwrap();
        let got = load(dir.path()).unwrap();
        assert_eq!(got[0], (a.clone(), Some("token-a".into())));
        // No token file, no date — whatever the registry says.
        assert_eq!(got[1].0.token_saved_at, None);
        assert_eq!(got[1].1, None);
        // An empty file is no token either.
        write_token(dir.path(), &a.id, " ").unwrap();
        assert_eq!(load(dir.path()).unwrap()[0].0.token_saved_at, None);
    }

    #[test]
    fn labels_are_unique() {
        for bad in ["", "  ", "a\nb", &"x".repeat(LABEL_MAX + 1)] {
            let e = validate_label(bad).unwrap_err();
            assert_eq!(e.detail.unwrap()["field"], "label", "{bad}");
        }
        assert_eq!(validate_label(&"é".repeat(LABEL_MAX)).unwrap().len(), 120);
        let acme = entry("Acme", "acme.atlassian.net");
        assert!(check_label(" aCME ", &[&acme]).is_err());
        assert_eq!(check_label(" other ", &[&acme]).unwrap(), "other");

        // The default: the site, then the email, then a number — never over 60 characters.
        let mut list = Vec::new();
        let mut add = |email: &str| {
            let label = default_label("acme.atlassian.net", email, &list);
            list.push(entry(&label, "acme.atlassian.net"));
            label
        };
        assert_eq!(add("me@example.com"), "acme");
        assert_eq!(add("me@example.com"), "acme · me@example.com");
        assert_eq!(add("me@example.com"), "acme · me@example.com-2");
        assert_eq!(add("me@example.com"), "acme · me@example.com-3");
        let long = format!("{}@example.com", "m".repeat(80));
        let (one, two) = (add(&long), add(&long));
        assert_eq!(one.chars().count(), LABEL_MAX);
        assert_eq!(two.chars().count(), LABEL_MAX);
        assert!(two.ends_with("-2"), "{two}");
        assert_eq!(
            default_label("jira.example.com", "x@y.z", &[]),
            "jira.example.com"
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_token_file_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Tmp::new();
        let c = entry("a", "acme.atlassian.net");
        write_token(dir.path(), &c.id, "t").unwrap();
        let mode = std::fs::metadata(token_path(dir.path(), &c.id))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
