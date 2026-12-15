//! multi-account A2: a Claude Code account on a config directory
//! the user ALREADY has — `~/.claude-perso`, say — instead of one Francois
//! mints under `<app_data>/accounts/`.
//!
//! The directory is the user's own, exactly like a Pi account's (FR-8 of
//! pi-provider-auth): Francois never seeds it from `~/.claude`, never copies
//! it, and never deletes it — not on remove, not on an abandoned re-login.
//! Registration opens no login PTY: the directory must already hold a
//! `.claude.json` with a signed-in identity, and that identity is what the row
//! shows. A later Re-login runs in that same directory.

use super::registry::{build_list, read_identity, validate_label};
use super::{emit, persist, AccountEvent, AccountInner, AccountKind, AccountRecord, AccountState};
use crate::account::Account;
use crate::ipc::{err, ok, AppError, ErrorCode, IpcResult};

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const MSG_NOT_A_DIR: &str = "this folder does not exist";
pub const MSG_NOT_SIGNED_IN: &str =
    "this folder has no signed-in Claude Code identity (.claude.json with an account)";
pub const MSG_DEFAULT_DIR: &str =
    "this folder is the Default account's (~/.claude) — use the Default account instead";
pub const MSG_TAKEN: &str = "another account already uses this folder";

/// What a valid existing directory yields: its canonical path and identity.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingDir {
    pub config_dir: String,
    pub email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
}

fn canonical(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// A2: check `dir` before a row is made of it. `default_dir` is the
/// built-in account's directory (`~/.claude`), which no added row may share.
/// Pure apart from reading the directory; nothing is written.
pub fn check_existing_dir(
    inner: &AccountInner,
    dir: &Path,
    default_dir: Option<&Path>,
) -> Result<ExistingDir, AppError> {
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(AppError::new(ErrorCode::InvalidInput, MSG_NOT_A_DIR));
    }
    let dir = canonical(dir);
    if default_dir.is_some_and(|d| canonical(d) == dir) {
        return Err(AppError::new(ErrorCode::InvalidInput, MSG_DEFAULT_DIR));
    }
    if inner
        .records
        .iter()
        .any(|r| canonical(Path::new(&r.config_dir)) == dir)
    {
        return Err(AppError::new(ErrorCode::InvalidInput, MSG_TAKEN));
    }
    let config_dir = dir.to_string_lossy().into_owned();
    let (email, organization) = read_identity(&config_dir);
    let Some(email) = email else {
        return Err(AppError::new(ErrorCode::InvalidInput, MSG_NOT_SIGNED_IN));
    };
    Ok(ExistingDir {
        config_dir,
        email,
        organization,
    })
}

/// A2: append the row. `existing_dir` marks the directory as the user's.
pub fn apply_add_existing(
    inner: &mut AccountInner,
    id: String,
    dir: ExistingDir,
    label: Option<&str>,
) -> Account {
    let label = label
        .map(str::to_string)
        .unwrap_or_else(|| default_label(&dir));
    inner.records.push(AccountRecord {
        id: id.clone(),
        label,
        email: Some(dir.email),
        organization: dir.organization,
        config_dir: dir.config_dir,
        created_at: crate::ids::now_ms(),
        kind: AccountKind::ClaudeCodeOauth,
        endpoint: None,
        pi: None,
        existing_dir: true,
    });
    build_list(inner)
        .into_iter()
        .find(|a| a.id == id)
        .expect("just inserted")
}

/// A2: `<email> · <folder>`, so two rows on one Anthropic identity read apart.
pub fn default_label(dir: &ExistingDir) -> String {
    let folder = Path::new(&dir.config_dir)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    format!("{} · {folder}", dir.email)
}

/// A2: a pasted path may start with `~`.
pub fn expand_tilde(raw: &str, home: Option<&Path>) -> PathBuf {
    let raw = raw.trim();
    match (raw.strip_prefix('~'), home) {
        (Some(rest), Some(h)) if rest.is_empty() || rest.starts_with('/') => {
            h.join(rest.trim_start_matches('/'))
        }
        _ => PathBuf::from(raw),
    }
}

/// A2: the signed-in `~/.claude*` folders not yet registered — `~/.claude`
/// itself (the Default account) excluded — so no picker is needed.
pub fn find_existing_dirs(inner: &AccountInner, home: &Path) -> Vec<ExistingDir> {
    let default_dir = home.join(".claude");
    let Ok(entries) = std::fs::read_dir(home) else {
        return Vec::new();
    };
    let mut out: Vec<ExistingDir> = entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(".claude"))
        .filter_map(|e| check_existing_dir(inner, &e.path(), Some(&default_dir)).ok())
        .collect();
    out.sort_by(|a, b| a.config_dir.cmp(&b.config_dir));
    out
}

/// A2: may Francois delete or seed this directory? Never for a Pi row nor
/// for an existing directory — both belong to the user.
pub fn francois_owns_dir(kind: AccountKind, existing_dir: bool) -> bool {
    kind != AccountKind::Pi && !existing_dir
}

/// francois:account:addExisting (A2).
#[tauri::command(async)]
pub fn account_add_existing(
    app: AppHandle,
    config_dir: String,
    label: Option<String>,
) -> IpcResult<Vec<Account>> {
    let label = match label.as_deref().map(validate_label) {
        Some(Err(msg)) => return err(ErrorCode::InvalidInput, msg),
        Some(Ok(l)) => Some(l),
        None => None,
    };
    let state = app.state::<AccountState>();
    let default_dir = crate::account::global_config_dir();
    let accounts = {
        let Ok(mut inner) = state.0.lock() else {
            return err(ErrorCode::Internal, "account state is unavailable");
        };
        let home = dirs::home_dir();
        let path = expand_tilde(&config_dir, home.as_deref());
        let dir = match check_existing_dir(&inner, &path, default_dir.as_deref()) {
            Ok(d) => d,
            Err(e) => return e.into(),
        };
        apply_add_existing(&mut inner, crate::ids::uuid(), dir, label.as_deref());
        if let Err(msg) = persist(&app, &inner) {
            eprintln!("accounts: could not persist accounts.json: {msg}");
        }
        build_list(&inner)
    };
    emit(
        &app,
        AccountEvent::List {
            accounts: accounts.clone(),
        },
    );
    ok(accounts)
}

/// francois:account:findExisting (A2): the folders `find_existing_dirs` sees.
#[tauri::command(async)]
pub fn account_find_existing(app: AppHandle) -> IpcResult<Vec<ExistingDir>> {
    let Some(home) = dirs::home_dir() else {
        return ok(Vec::new());
    };
    let state = app.state::<AccountState>();
    let Ok(inner) = state.0.lock() else {
        return err(ErrorCode::Internal, "account state is unavailable");
    };
    ok(find_existing_dirs(&inner, &home))
}

/// francois:account:pickExisting (A2): the folder dialog, parented to the
/// calling window (unparented it can open blank behind the app) and opened on
/// the home folder. `None` = cancelled.
#[tauri::command(async)]
pub fn account_pick_existing(window: tauri::Window) -> IpcResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let mut dialog = window.dialog().file().set_parent(&window);
    if let Some(home) = dirs::home_dir() {
        dialog = dialog.set_directory(home);
    }
    ok(dialog
        .blocking_pick_folder()
        .and_then(|fp| fp.as_path().map(|p| p.to_string_lossy().into_owned())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::testutil::{inner_fixture, tmp_account_dir};
    use serde_json::json;

    fn signed_in(tag: &str) -> PathBuf {
        let dir = tmp_account_dir(tag);
        let doc = json!({ "oauthAccount": { "emailAddress": "perso@acme.io", "organizationName": "Acme" } });
        std::fs::write(dir.join(".claude.json"), doc.to_string()).unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();
        dir
    }

    #[test]
    fn a_signed_in_existing_dir_becomes_a_row_that_owns_nothing() {
        let dir = signed_in("existing-ok");
        let mut inner = inner_fixture(&["a"], "default");
        let found = check_existing_dir(&inner, &dir, None).expect("valid");
        assert_eq!(found.email, "perso@acme.io");
        let account = apply_add_existing(&mut inner, "x".into(), found.clone(), None);
        assert_eq!(account.email.as_deref(), Some("perso@acme.io"));
        assert_eq!(
            account.config_dir.as_deref(),
            Some(found.config_dir.as_str())
        );
        assert!(account.existing_dir);
        let rec = inner.records.iter().find(|r| r.id == "x").unwrap();
        assert!(rec.existing_dir);
        assert_eq!(rec.kind, AccountKind::ClaudeCodeOauth);
        assert!(!francois_owns_dir(rec.kind, rec.existing_dir));
        // Nothing was seeded or written into the user's folder.
        let mut names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, vec![".claude.json", "settings.json"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_default_label_names_the_folder() {
        let dir = signed_in("existing-lbl");
        let mut inner = inner_fixture(&[], "default");
        let found = check_existing_dir(&inner, &dir, None).unwrap();
        let name = dir.file_name().unwrap().to_string_lossy().into_owned();
        let account = apply_add_existing(&mut inner, "x".into(), found, None);
        assert_eq!(account.label, format!("perso@acme.io · {name}"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_tilde_path_expands_against_home() {
        let home = Path::new("/Users/me");
        assert_eq!(
            expand_tilde(" ~/.claude-perso ", Some(home)),
            home.join(".claude-perso")
        );
        assert_eq!(expand_tilde("~", Some(home)), home.to_path_buf());
        assert_eq!(expand_tilde("/abs/x", Some(home)), PathBuf::from("/abs/x"));
        assert_eq!(
            expand_tilde("~other/x", Some(home)),
            PathBuf::from("~other/x")
        );
    }

    #[test]
    fn the_scan_lists_signed_in_claude_folders_only() {
        let home = tmp_account_dir("existing-home");
        let ok_dir = home.join(".claude-perso");
        std::fs::create_dir_all(&ok_dir).unwrap();
        let doc = json!({ "oauthAccount": { "emailAddress": "perso@acme.io" } });
        std::fs::write(ok_dir.join(".claude.json"), doc.to_string()).unwrap();
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(home.join(".claude/.claude.json"), doc.to_string()).unwrap();
        std::fs::create_dir_all(home.join(".claude-empty")).unwrap();
        std::fs::create_dir_all(home.join("other")).unwrap();
        std::fs::write(home.join("other/.claude.json"), doc.to_string()).unwrap();
        let mut inner = inner_fixture(&[], "default");
        let found = find_existing_dirs(&inner, &home);
        assert_eq!(found.len(), 1);
        assert!(found[0].config_dir.ends_with(".claude-perso"));
        assert_eq!(found[0].email, "perso@acme.io");
        apply_add_existing(&mut inner, "x".into(), found[0].clone(), None);
        assert!(find_existing_dirs(&inner, &home).is_empty());
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn the_same_identity_on_another_folder_is_accepted() {
        let a = signed_in("existing-same-a");
        let b = signed_in("existing-same-b");
        let mut inner = inner_fixture(&[], "default");
        inner.default_email = Some("perso@acme.io".into());
        let first = check_existing_dir(&inner, &a, None).unwrap();
        apply_add_existing(&mut inner, "x".into(), first, None);
        assert!(check_existing_dir(&inner, &b, None).is_ok());
        std::fs::remove_dir_all(&a).ok();
        std::fs::remove_dir_all(&b).ok();
    }

    #[test]
    fn a_label_given_wins_over_the_email() {
        let dir = signed_in("existing-label");
        let mut inner = inner_fixture(&[], "default");
        let found = check_existing_dir(&inner, &dir, None).unwrap();
        let account = apply_add_existing(&mut inner, "x".into(), found, Some("Perso"));
        assert_eq!(account.label, "Perso");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_dir_without_a_signed_in_identity_is_refused() {
        let dir = tmp_account_dir("existing-empty");
        let inner = inner_fixture(&[], "default");
        let e = check_existing_dir(&inner, &dir, None).unwrap_err();
        assert_eq!(e.message, MSG_NOT_SIGNED_IN);
        std::fs::write(
            dir.join(".claude.json"),
            r#"{"oauthAccount":{"emailAddress":""}}"#,
        )
        .unwrap();
        assert_eq!(
            check_existing_dir(&inner, &dir, None).unwrap_err().message,
            MSG_NOT_SIGNED_IN
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_or_relative_dir_is_refused() {
        let inner = inner_fixture(&[], "default");
        let gone = std::env::temp_dir().join("francois-acct-no-such-dir-zz");
        assert_eq!(
            check_existing_dir(&inner, &gone, None).unwrap_err().message,
            MSG_NOT_A_DIR
        );
        assert_eq!(
            check_existing_dir(&inner, Path::new("relative/dir"), None)
                .unwrap_err()
                .message,
            MSG_NOT_A_DIR
        );
    }

    #[test]
    fn the_default_accounts_dir_is_refused() {
        let dir = signed_in("existing-default");
        let inner = inner_fixture(&[], "default");
        let e = check_existing_dir(&inner, &dir, Some(&dir)).unwrap_err();
        assert_eq!(e.message, MSG_DEFAULT_DIR);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn two_accounts_on_one_dir_are_refused() {
        let dir = signed_in("existing-twice");
        let mut inner = inner_fixture(&[], "default");
        let found = check_existing_dir(&inner, &dir, None).unwrap();
        apply_add_existing(&mut inner, "x".into(), found, None);
        // Same folder, spelled with a trailing `.` component.
        let e = check_existing_dir(&inner, &dir.join("."), None).unwrap_err();
        assert_eq!(e.message, MSG_TAKEN);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn francois_owns_only_the_dirs_it_minted() {
        assert!(francois_owns_dir(AccountKind::ClaudeCodeOauth, false));
        assert!(francois_owns_dir(AccountKind::CodexCli, false));
        assert!(!francois_owns_dir(AccountKind::ClaudeCodeOauth, true));
        assert!(!francois_owns_dir(AccountKind::Pi, false));
    }

    #[test]
    fn the_flag_survives_a_round_trip_and_is_absent_on_old_records() {
        let dir = signed_in("existing-serde");
        let mut inner = inner_fixture(&[], "default");
        let found = check_existing_dir(&inner, &dir, None).unwrap();
        apply_add_existing(&mut inner, "x".into(), found, None);
        let text = serde_json::to_string(&inner.records[0]).unwrap();
        assert!(text.contains(r#""existingDir":true"#), "{text}");
        let back: AccountRecord = serde_json::from_str(&text).unwrap();
        assert!(back.existing_dir);
        let old = crate::account::testutil::record_fixture("o", "old");
        let text = serde_json::to_string(&old).unwrap();
        assert!(!text.contains("existingDir"), "{text}");
        let back: AccountRecord = serde_json::from_str(&text).unwrap();
        assert!(!back.existing_dir);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A2: what `config_dir_of` hands every spawn of this account (sessions
    /// and `cohorte`, whose `Plan` sets `CLAUDE_CONFIG_DIR` from it — proven by
    /// cohorte/cli.rs `a_spawned_child_sees_the_scrubbed_environment`) is the
    /// user's folder itself, unchanged.
    #[test]
    fn the_listed_config_dir_is_the_users_folder() {
        let dir = signed_in("existing-env");
        let mut inner = inner_fixture(&[], "default");
        let found = check_existing_dir(&inner, &dir, None).unwrap();
        apply_add_existing(&mut inner, "x".into(), found.clone(), None);
        let listed = build_list(&inner)
            .into_iter()
            .find(|a| a.id == "x")
            .unwrap();
        assert_eq!(
            listed.config_dir.as_deref(),
            Some(found.config_dir.as_str())
        );
        assert_eq!(inner.records[0].config_dir, found.config_dir);
        std::fs::remove_dir_all(&dir).ok();
    }
}
