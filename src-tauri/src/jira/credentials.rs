//! FR-3b: the saved connection — site, email and the API token (decision 1, research
//! §Recommendation *Token storage*). The token lives alone in `<config>/jira/<site>.token`,
//! written user-only by `fs_util::write_user_only_file` (`0600` on unix, a user-only ACL on
//! Windows); `{ site, email, tokenSavedAt }` live beside it in `connection.json`.
//!
//! The token is **write-only across IPC**: `Credentials` has no `Debug`/`Serialize`, nothing in
//! this module formats it into a message, and the only reader is `rest.rs`'s Basic header.

use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub const DIR: &str = "jira";
pub const META_FILE: &str = "connection.json";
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

/// `connection.json`: what the card shows. Never the token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedMeta {
    pub site: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_saved_at: Option<i64>,
}

/// The live credentials, shared by `RestClient` (reads) and the connect/disconnect commands
/// (writes). `meta` survives a disconnect so the form can prefill.
#[derive(Default)]
pub struct CredentialSlot {
    creds: RwLock<Option<Credentials>>,
    meta: RwLock<Option<SavedMeta>>,
}

impl CredentialSlot {
    pub fn get(&self) -> Option<Credentials> {
        self.creds.read().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub fn meta(&self) -> Option<SavedMeta> {
        self.meta.read().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub fn set(&self, creds: Option<Credentials>, meta: Option<SavedMeta>) {
        *self.creds.write().unwrap_or_else(|p| p.into_inner()) = creds;
        *self.meta.write().unwrap_or_else(|p| p.into_inner()) = meta;
    }
}

fn invalid(field: &str, message: &str) -> AppError {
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

fn token_path(dir: &Path, site: &str) -> PathBuf {
    dir.join(DIR).join(format!("{site}.token"))
}

fn meta_path(dir: &Path) -> PathBuf {
    dir.join(DIR).join(META_FILE)
}

fn internal(what: &str) -> AppError {
    // No path, no io error text: the path names the site, which is not secret, but the message
    // has nothing a user can act on beyond this.
    AppError::new(
        ErrorCode::Internal,
        format!("Couldn't {what} the Jira connection on this machine."),
    )
}

/// Reads the saved connection. A missing or unreadable meta file is "nothing saved"; a meta
/// without a readable token file is a disconnected one (prefill only).
pub fn load(dir: &Path) -> (Option<Credentials>, Option<SavedMeta>) {
    let meta: Option<SavedMeta> = std::fs::read(meta_path(dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let Some(mut meta) = meta else {
        return (None, None);
    };
    // A hand-edited site must still be a hostname before it names a file or a URL.
    let Ok(site) = normalize_site(&meta.site) else {
        return (None, None);
    };
    meta.site = site;
    let token = std::fs::read_to_string(token_path(dir, &meta.site))
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    match token {
        Some(token) => (
            Some(Credentials {
                site: meta.site.clone(),
                email: meta.email.clone(),
                token,
            }),
            Some(meta),
        ),
        None => {
            meta.token_saved_at = None;
            (None, Some(meta))
        }
    }
}

/// FR-3b: the token file first (user-only), then the meta; a previous site's token is removed.
pub fn save(dir: &Path, creds: &Credentials, now: i64) -> Result<SavedMeta, AppError> {
    let previous = load(dir).1;
    crate::fs_util::write_user_only_file(&token_path(dir, &creds.site), creds.token.as_bytes())
        .map_err(|_| internal("save"))?;
    let meta = SavedMeta {
        site: creds.site.clone(),
        email: creds.email.clone(),
        token_saved_at: Some(now),
    };
    let bytes = serde_json::to_vec_pretty(&meta).map_err(|_| internal("save"))?;
    crate::fs_util::write_atomic(&meta_path(dir), &bytes).map_err(|_| internal("save"))?;
    if let Some(prev) = previous {
        if prev.site != creds.site {
            let _ = std::fs::remove_file(token_path(dir, &prev.site));
        }
    }
    Ok(meta)
}

/// FR-3b `jira_disconnect`: the token file goes; site and email stay for the form.
pub fn forget_token(dir: &Path) -> Result<Option<SavedMeta>, AppError> {
    let Some(mut meta) = load(dir).1 else {
        return Ok(None);
    };
    match std::fs::remove_file(token_path(dir, &meta.site)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(internal("forget")),
    }
    meta.token_saved_at = None;
    let bytes = serde_json::to_vec_pretty(&meta).map_err(|_| internal("forget"))?;
    crate::fs_util::write_atomic(&meta_path(dir), &bytes).map_err(|_| internal("forget"))?;
    Ok(Some(meta))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh directory, removed on drop.
    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Tmp {
            let p = std::env::temp_dir().join(format!("jira-creds-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn creds(site: &str) -> Credentials {
        Credentials {
            site: site.into(),
            email: "me@example.com".into(),
            token: "ATATT3xFfGF0-secret".into(),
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
        let s = format!("{:?}", creds("acme.atlassian.net"));
        assert!(!s.contains("secret"));
        assert!(s.contains("<redacted>"));
    }

    #[test]
    fn save_load_forget_round_trip() {
        let dir = Tmp::new();
        assert_eq!(load(dir.path()), (None, None));
        let meta = save(dir.path(), &creds("acme.atlassian.net"), 42).unwrap();
        assert_eq!(meta.token_saved_at, Some(42));
        let (c, m) = load(dir.path());
        assert_eq!(c.unwrap(), creds("acme.atlassian.net"));
        assert_eq!(m.unwrap(), meta);
        // The meta file never carries the token.
        let raw = std::fs::read_to_string(dir.path().join("jira/connection.json")).unwrap();
        assert!(!raw.contains("secret"));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("jira/acme.atlassian.net.token")).unwrap(),
            "ATATT3xFfGF0-secret"
        );

        let kept = forget_token(dir.path()).unwrap().unwrap();
        assert_eq!(kept.site, "acme.atlassian.net");
        assert_eq!(kept.email, "me@example.com");
        assert_eq!(kept.token_saved_at, None);
        assert!(!dir.path().join("jira/acme.atlassian.net.token").exists());
        let (c, m) = load(dir.path());
        assert!(c.is_none());
        assert_eq!(m.unwrap().email, "me@example.com");
    }

    #[test]
    fn a_new_site_removes_the_previous_sites_token() {
        let dir = Tmp::new();
        save(dir.path(), &creds("old.atlassian.net"), 1).unwrap();
        save(dir.path(), &creds("new.atlassian.net"), 2).unwrap();
        assert!(!dir.path().join("jira/old.atlassian.net.token").exists());
        assert!(dir.path().join("jira/new.atlassian.net.token").exists());
    }

    #[test]
    fn a_hand_edited_site_that_is_not_a_host_loads_as_nothing() {
        let dir = Tmp::new();
        std::fs::create_dir_all(dir.path().join("jira")).unwrap();
        std::fs::write(
            dir.path().join("jira/connection.json"),
            r#"{"site":"../../x","email":"me@example.com","tokenSavedAt":1}"#,
        )
        .unwrap();
        assert_eq!(load(dir.path()), (None, None));
    }

    #[cfg(unix)]
    #[test]
    fn the_token_file_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Tmp::new();
        save(dir.path(), &creds("acme.atlassian.net"), 1).unwrap();
        let mode = std::fs::metadata(dir.path().join("jira/acme.atlassian.net.token"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
