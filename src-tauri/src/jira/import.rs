//! jira-multi-account FR-10: the single connection of an older version, brought into the registry.
//!
//! An older version keeps `jira/connection.json` (`{ site, email, tokenSavedAt }`) and
//! `jira/<site>.token`. What triggers the import is those files, not a *done* flag: it can stop
//! after any of its writes and simply runs again, and a token typed in an older version that was
//! gone back to is picked up the same way. `connection.json` is kept and never written here — it
//! says which account the older version's data belongs to; only *Remove* deletes it (FR-8).

use super::credentials::{self, SavedConnection, CONNECTIONS_MAX, DIR};
use crate::ipc::AppError;
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub const OLD_FILE: &str = "connection.json";

/// The *old connection*: what `connection.json` names.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OldConnection {
    site: String,
    email: String,
    #[serde(default)]
    token_saved_at: Option<i64>,
}

fn old_path(dir: &Path) -> PathBuf {
    dir.join(DIR).join(OLD_FILE)
}

fn old_token_path(dir: &Path, site: &str) -> PathBuf {
    dir.join(DIR).join(format!("{site}.token"))
}

/// `None` when the file is missing or does not name a usable account. The site is normalised
/// before it names a file (the file may have been edited by hand).
fn old_connection(dir: &Path) -> Option<OldConnection> {
    let mut old: OldConnection =
        serde_json::from_slice(&std::fs::read(old_path(dir)).ok()?).ok()?;
    old.site = credentials::normalize_site(&old.site).ok()?;
    old.email = credentials::validate_email(&old.email).ok()?;
    Some(old)
}

/// FR-10, at startup. An error leaves what was written so far; the next run goes on from there.
pub fn run(dir: &Path) -> Result<(), AppError> {
    run_with(dir, &mut || Ok(()))
}

/// [`run`], calling `wrote` after each write — where a test stops it.
fn run_with(dir: &Path, wrote: &mut dyn FnMut() -> Result<(), AppError>) -> Result<(), AppError> {
    let Some(old) = old_connection(dir) else {
        return Ok(());
    };
    // Unreadable ⇒ out, with every file as it was (FR-1).
    let registry = credentials::read_registry(dir)?;
    let old_token = old_token_path(dir, &old.site);
    if registry.is_some() && !old_token.try_exists().unwrap_or(true) {
        return Ok(());
    }

    let mut list: Vec<SavedConnection> = registry.unwrap_or_default();
    let at = match list
        .iter()
        .position(|c| c.is_account(&old.site, &old.email))
    {
        Some(at) => at,
        None if list.len() >= CONNECTIONS_MAX => return Ok(()),
        None => {
            list.insert(
                0,
                SavedConnection {
                    id: uuid::Uuid::new_v4().to_string(),
                    label: credentials::default_label(&old.site, &old.email, &list),
                    site: old.site.clone(),
                    email: old.email.clone(),
                    token_saved_at: None,
                },
            );
            credentials::write_registry(dir, &list)?;
            wrote()?;
            0
        }
    };

    let token = match std::fs::read_to_string(&old_token) {
        Ok(t) => t.trim().to_string(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(credentials::internal("import")),
    };
    if token.is_empty() {
        return credentials::remove_file(&old_token);
    }
    let saved_at = old
        .token_saved_at
        .unwrap_or_else(|| credentials::modified_at(&old_token));
    let id = list[at].id.clone();
    // A token saved later in this version: the old file is stale. Only the registry's own date
    // says so — an interrupted import leaves a token file without one, which proves nothing.
    let later = list[at].token_saved_at.is_some_and(|t| t > saved_at);
    if later && credentials::read_token(dir, &id).is_some() {
        return credentials::remove_file(&old_token);
    }
    credentials::write_token(dir, &id, &token)?;
    wrote()?;
    if credentials::read_token(dir, &id).as_deref() != Some(token.as_str()) {
        return Err(credentials::internal("import"));
    }
    list[at].token_saved_at = Some(saved_at);
    credentials::write_registry(dir, &list)?;
    wrote()?;
    credentials::remove_file(&old_token)
}

/// The old connection's site (FR-10, FR-18): what `connection.json` names, when the registry has
/// that account.
pub fn old_site(dir: &Path) -> Option<String> {
    let list = credentials::read_registry(dir).ok()??;
    old_entry(dir, &list).map(|c| c.site.clone())
}

/// The *old connection* in `list`, the registry: the account `connection.json` names.
pub fn old_entry<'a>(dir: &Path, list: &'a [SavedConnection]) -> Option<&'a SavedConnection> {
    let old = old_connection(dir)?;
    list.iter().find(|c| c.is_account(&old.site, &old.email))
}

/// FR-7 / FR-8: the `<site>.token` the import could not delete, if it is this account's — left
/// there, it would bring the token back at the next start.
pub fn forget_token(dir: &Path, c: &SavedConnection) -> Result<(), AppError> {
    match old_connection(dir) {
        Some(old) if c.is_account(&old.site, &old.email) => {
            credentials::remove_file(&old_token_path(dir, &old.site))
        }
        _ => Ok(()),
    }
}

/// FR-8: `connection.json`, if it names this account.
pub fn forget(dir: &Path, c: &SavedConnection) -> Result<(), AppError> {
    match old_connection(dir) {
        Some(old) if c.is_account(&old.site, &old.email) => {
            credentials::remove_file(&old_path(dir))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::Tmp;

    const SITE: &str = "acme.atlassian.net";
    const EMAIL: &str = "me@example.com";

    /// The files an older version leaves: `connection.json`, and its token unless `None`.
    fn old_files(dir: &Path, site: &str, saved_at: i64, token: Option<&str>) {
        let jira = dir.join(DIR);
        std::fs::create_dir_all(&jira).unwrap();
        let meta = match token {
            Some(_) => {
                serde_json::json!({ "site": site, "email": EMAIL, "tokenSavedAt": saved_at })
            }
            None => serde_json::json!({ "site": site, "email": EMAIL }),
        };
        std::fs::write(jira.join(OLD_FILE), meta.to_string()).unwrap();
        if let Some(t) = token {
            std::fs::write(old_token_path(dir, site), t).unwrap();
        }
    }

    fn has_old_token(dir: &Path) -> bool {
        old_token_path(dir, SITE).exists()
    }

    #[test]
    fn the_old_connection_becomes_the_first_with_its_token() {
        let dir = Tmp::new();
        run(dir.path()).unwrap();
        assert_eq!(credentials::read_registry(dir.path()).unwrap(), None);

        old_files(dir.path(), SITE, 42, Some("tok-old\n"));
        assert_eq!(old_site(dir.path()), None, "not in the registry yet");
        let before = std::fs::read(old_path(dir.path())).unwrap();
        run(dir.path()).unwrap();
        let got = credentials::load(dir.path()).unwrap();
        assert_eq!(got.len(), 1);
        let (c, token) = &got[0];
        assert_eq!(
            (c.label.as_str(), c.site.as_str(), c.email.as_str()),
            ("acme", SITE, EMAIL)
        );
        assert_eq!(c.token_saved_at, Some(42));
        assert_eq!(token.as_deref(), Some("tok-old"));
        assert!(!has_old_token(dir.path()));
        assert_eq!(std::fs::read(old_path(dir.path())).unwrap(), before);
        assert_eq!(old_site(dir.path()).as_deref(), Some(SITE));

        // Once imported, another start changes nothing.
        run(dir.path()).unwrap();
        assert_eq!(credentials::load(dir.path()).unwrap(), got);
    }

    /// Each write — the entry, the token, its date — then the same import to the end.
    #[test]
    fn the_import_survives_a_stop_after_each_write() {
        for stop_after in 1..=3 {
            let dir = Tmp::new();
            old_files(dir.path(), SITE, 42, Some("tok-old"));
            let mut writes = 0;
            let stopped = run_with(dir.path(), &mut || {
                writes += 1;
                if writes == stop_after {
                    Err(credentials::internal("import"))
                } else {
                    Ok(())
                }
            });
            assert!(stopped.is_err(), "{stop_after}");
            // The source is there until its copy is complete.
            assert!(has_old_token(dir.path()), "{stop_after}");
            let id = credentials::load(dir.path()).unwrap()[0].0.id.clone();

            run(dir.path()).unwrap();
            let got = credentials::load(dir.path()).unwrap();
            assert_eq!(got.len(), 1, "{stop_after}");
            assert_eq!(got[0].0.id, id);
            assert_eq!(got[0].0.token_saved_at, Some(42));
            assert_eq!(got[0].1.as_deref(), Some("tok-old"));
            assert!(!has_old_token(dir.path()));
        }
    }

    #[test]
    fn a_missing_old_token_imports_signed_out() {
        let dir = Tmp::new();
        old_files(dir.path(), SITE, 0, None);
        run(dir.path()).unwrap();
        let got = credentials::load(dir.path()).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0.site, SITE);
        assert_eq!(got[0].0.email, EMAIL);
        assert_eq!(got[0].0.token_saved_at, None);
        assert_eq!(got[0].1, None);
    }

    #[test]
    fn a_token_written_by_an_older_version_is_imported_again() {
        let dir = Tmp::new();
        old_files(dir.path(), SITE, 42, Some("tok-1"));
        run(dir.path()).unwrap();
        let id = credentials::load(dir.path()).unwrap()[0].0.id.clone();

        old_files(dir.path(), SITE, 50, Some("tok-2"));
        run(dir.path()).unwrap();
        let got = credentials::load(dir.path()).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0.id, id);
        assert_eq!(got[0].0.token_saved_at, Some(50));
        assert_eq!(got[0].1.as_deref(), Some("tok-2"));

        // Another account typed there comes in first; this one keeps its token.
        old_files(dir.path(), "new.atlassian.net", 60, Some("tok-new"));
        run(dir.path()).unwrap();
        let got = credentials::load(dir.path()).unwrap();
        assert_eq!(got[0].0.site, "new.atlassian.net");
        assert_eq!(got[0].1.as_deref(), Some("tok-new"));
        assert_eq!(got[1].1.as_deref(), Some("tok-2"));
    }

    #[test]
    fn a_stale_old_token_is_deleted_and_not_copied() {
        let dir = Tmp::new();
        old_files(dir.path(), SITE, 42, Some("tok-1"));
        run(dir.path()).unwrap();
        let mut c = credentials::load(dir.path()).unwrap().remove(0).0;
        credentials::write_token(dir.path(), &c.id, "tok-newer").unwrap();
        c.token_saved_at = Some(100);
        credentials::write_registry(dir.path(), std::slice::from_ref(&c)).unwrap();

        old_files(dir.path(), SITE, 42, Some("tok-1"));
        run(dir.path()).unwrap();
        assert!(!has_old_token(dir.path()));
        assert_eq!(
            credentials::load(dir.path()).unwrap(),
            vec![(c, Some("tok-newer".into()))]
        );
    }

    #[test]
    fn unusable_files_are_left_alone() {
        // `connection.json` names no account.
        for bad in [
            "not json",
            r#"{"site":"../../x","email":"me@example.com","tokenSavedAt":1}"#,
            r#"{"site":"acme","email":""}"#,
        ] {
            let dir = Tmp::new();
            std::fs::create_dir_all(dir.path().join(DIR)).unwrap();
            std::fs::write(old_path(dir.path()), bad).unwrap();
            run(dir.path()).unwrap();
            assert_eq!(credentials::read_registry(dir.path()).unwrap(), None);
        }
        // The registry cannot be read: nothing is migrated over it.
        let dir = Tmp::new();
        old_files(dir.path(), SITE, 42, Some("tok-old"));
        let registry = dir.path().join(DIR).join(credentials::REGISTRY_FILE);
        std::fs::write(&registry, "garbage").unwrap();
        assert!(run(dir.path()).is_err());
        assert_eq!(std::fs::read_to_string(&registry).unwrap(), "garbage");
        assert!(has_old_token(dir.path()));
    }
}
