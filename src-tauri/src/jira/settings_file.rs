//! `jira.json` on disk (jira-tickets FR-7; jira-multi-account FR-22, FR-27, FR-28) — the only file
//! of the module allowed to write it. Never ticket text (FR-39), never a credential.
//!
//! The mappings of every connection are under `associations`, their options under `connections`.
//! The keys an older version reads (`mappings`, `criteriaSource`, `writes.startStatus`,
//! `writes.handBackStatus`) are still **written**, as a projection of the *old connection* alone:
//! an older version mirrors cohorte to Jira without a click, and must never find there a project
//! of another site. They are **read** only where `associations` is missing — which is both a file
//! from before the connections, and what an older version leaves when it saves ([`migrate`]).

use super::credentials::SavedConnection;
use super::{
    bridge_settings, CriteriaSource, JiraConnectionOptions, JiraProjectMapping, JiraSettings,
    SETTINGS_FILE,
};
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::Path;

/// The registry, as `jira.json` needs it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Accounts {
    pub all: Vec<SavedConnection>,
    /// The id of the *old connection*: the one an older version knows (jira-multi-account FR-10).
    pub old: Option<String>,
}

impl Accounts {
    /// FR-28: whose the rows of an older version are — the old connection's; without one, the only
    /// connection's. Otherwise nobody can tell, and it is not guessed.
    pub(super) fn heir(&self) -> Option<&str> {
        match (&self.old, self.all.as_slice()) {
            (Some(id), _) => Some(id),
            (None, [only]) => Some(&only.id),
            _ => None,
        }
    }

    fn site_of(&self, id: Option<&str>) -> Option<&str> {
        let c = self.all.iter().find(|c| Some(c.id.as_str()) == id)?;
        Some(&c.site)
    }
}

const ASSOCIATIONS: &str = "associations";
const UNATTACHED_OPTIONS: &str = "unattachedOptions";

/// The options of an older version, while no connection can be given them.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct LooseOptions {
    criteria_source: CriteriaSource,
    start_status: Option<String>,
    hand_back_status: Option<String>,
}

#[derive(Default)]
struct Stored {
    settings: JiraSettings,
    loose: Option<LooseOptions>,
    /// `associations` is there: the old keys were not read.
    migrated: bool,
    cohorte: Option<Value>,
}

/// `jira.json` has several writers, each a read-modify-write of one file; they take this lock so
/// none loses another's keys.
static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn locked() -> std::sync::MutexGuard<'static, ()> {
    FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner())
}

fn internal(message: &str) -> AppError {
    AppError::new(ErrorCode::Internal, message)
}

/// `None` when there is no file. One that is not a JSON object is `INTERNAL`, never replaced by
/// defaults: the next save would drop the user's mappings.
fn read_doc(dir: &Path) -> Result<Option<Map<String, Value>>, AppError> {
    let raw = match std::fs::read(dir.join(SETTINGS_FILE)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(internal("Could not read the Jira settings.")),
    };
    match serde_json::from_slice(&raw) {
        Ok(Value::Object(doc)) => Ok(Some(doc)),
        _ => Err(internal("The Jira settings file is not valid.")),
    }
}

fn write_doc(dir: &Path, doc: Map<String, Value>) -> Result<(), AppError> {
    let bytes = serde_json::to_vec_pretty(&Value::Object(doc))
        .map_err(|_| internal("Could not encode the Jira settings."))?;
    std::fs::create_dir_all(dir)
        .and_then(|()| crate::fs_util::write_atomic(&dir.join(SETTINGS_FILE), &bytes))
        .map_err(|_| internal("Could not save the Jira settings."))
}

fn decode(mut doc: Map<String, Value>) -> Result<Stored, AppError> {
    let invalid = |_| internal("The Jira settings file is not valid.");
    let cohorte = doc.remove("cohorte");
    let associations = doc.remove(ASSOCIATIONS);
    let migrated = associations.is_some();
    let loose: Option<LooseOptions> = if migrated {
        doc.remove(UNATTACHED_OPTIONS)
            .map(serde_json::from_value)
            .transpose()
            .map_err(invalid)?
    } else {
        let mut old = Map::new();
        let writes = doc.get("writes");
        for (value, key) in [
            (doc.get("criteriaSource"), "criteriaSource"),
            (writes.and_then(|w| w.get("startStatus")), "startStatus"),
            (
                writes.and_then(|w| w.get("handBackStatus")),
                "handBackStatus",
            ),
        ] {
            if let Some(v) = value {
                old.insert(key.into(), v.clone());
            }
        }
        Some(serde_json::from_value(Value::Object(old)).map_err(invalid)?)
    };
    if let Some(rows) = associations {
        doc.insert("mappings".into(), rows);
    }
    let mut settings: JiraSettings = serde_json::from_value(Value::Object(doc)).map_err(invalid)?;
    if !migrated {
        settings.connections.clear();
        for m in &mut settings.mappings {
            m.connection_id = None;
            m.jql = None;
        }
    }
    Ok(Stored {
        settings,
        loose: loose.filter(|o| *o != LooseOptions::default()),
        migrated,
        cohorte,
    })
}

/// FR-27: the new keys, and the old ones as the old connection alone has them.
fn encode(stored: &Stored, accounts: &Accounts) -> Result<Map<String, Value>, AppError> {
    let failed = |_| internal("Could not encode the Jira settings.");
    let Value::Object(mut doc) = serde_json::to_value(&stored.settings).map_err(failed)? else {
        return Err(internal("Could not encode the Jira settings."));
    };
    doc.remove("mappings");
    doc.insert(ASSOCIATIONS.into(), json!(stored.settings.mappings));

    let old = match &accounts.old {
        Some(id) => stored.settings.for_connection(id),
        None => super::ConnectionSettings::default(),
    };
    let rows: Vec<JiraProjectMapping> = old
        .mappings
        .into_iter()
        .map(|m| JiraProjectMapping {
            connection_id: None,
            jql: None,
            ..m
        })
        .collect();
    doc.insert("mappings".into(), json!(rows));
    doc.insert("criteriaSource".into(), json!(old.criteria_source));
    if let Some(Value::Object(writes)) = doc.get_mut("writes") {
        writes.insert("startStatus".into(), json!(old.start_status));
        writes.insert("handBackStatus".into(), json!(old.hand_back_status));
    }

    if let Some(loose) = &stored.loose {
        doc.insert(UNATTACHED_OPTIONS.into(), json!(loose));
    }
    let mut cohorte = stored.cohorte.clone();
    bridge_settings::project(&mut cohorte, accounts.old.as_deref());
    if let Some(cohorte) = cohorte {
        doc.insert("cohorte".into(), cohorte);
    }
    Ok(doc)
}

/// FR-28's rule, over what is not attached yet: the rows and the options of an older version go to
/// [`Accounts::heir`]. A row that would break FR-20 there (its project is mapped on that site
/// already, or its key is on two sites of one Francois project) stays unattached: attached, it
/// would make every later save refused. True when something changed.
fn attach(stored: &mut Stored, accounts: &Accounts) -> bool {
    let Some(heir) = accounts.heir() else {
        return false;
    };
    let mut changed = false;
    let site = accounts.site_of(Some(heir));
    let rows = &mut stored.settings.mappings;
    for i in 0..rows.len() {
        if rows[i].connection_id.is_some() {
            continue;
        }
        let clashes = rows.iter().any(|m| {
            m.connection_id.is_some()
                && m.jira_project_key == rows[i].jira_project_key
                && (accounts.site_of(m.connection_id.as_deref()) == site
                    || m.project_id == rows[i].project_id)
        });
        if !clashes {
            rows[i].connection_id = Some(heir.to_string());
            changed = true;
        }
    }
    if let Some(o) = stored.loose.take() {
        changed = true;
        let options = &mut stored.settings.connections;
        if !options.iter().any(|row| row.connection_id == heir) {
            options.push(JiraConnectionOptions {
                connection_id: heir.to_string(),
                criteria_source: o.criteria_source,
                start_status: o.start_status,
                hand_back_status: o.hand_back_status,
            });
        }
    }
    changed
}

/// Reads `jira.json` from `dir`; a missing file is the defaults. Rows nobody attached yet come
/// without a `connectionId`. Nothing is written.
pub fn load_settings(dir: &Path) -> Result<JiraSettings, AppError> {
    let doc = read_doc(dir)?.unwrap_or_default();
    Ok(decode(doc)?.settings)
}

/// jira-multi-account FR-28, at startup — after the registry is read, so never when it cannot be —
/// and when the registry gets its first connection. Its trigger is what the file holds, so it can
/// be run at any time: a file from before the connections, or one an older version saved again, is
/// migrated in one write; a row left unattached is tried again. Nothing happens without a
/// connection to attach to. Never calls Jira.
pub fn migrate(dir: &Path, accounts: &Accounts) -> Result<(), AppError> {
    let _guard = locked();
    let Some(doc) = read_doc(dir)? else {
        return Ok(());
    };
    let mut stored = decode(doc.clone())?;
    if accounts.all.is_empty() {
        return Ok(());
    }
    let attached = attach(&mut stored, accounts)
        | bridge_settings::attach(&mut stored.cohorte, accounts.heir());
    let next = encode(&stored, accounts)?;
    // FR-27: an older version that went to another account left the projection of the last one.
    let same = |key: &&str| next.get(*key) == doc.get(*key);
    let projected = ["mappings", "criteriaSource", "writes", "cohorte"];
    if stored.migrated && !attached && projected.iter().all(same) {
        return Ok(());
    }
    write_doc(dir, next)
}

/// FR-7: replaces the settings, atomically. The `cohorte` key (jira-cohorte-bridge, JI-12), which
/// [`JiraSettings`] does not model, keeps what it holds.
pub fn save_settings(
    dir: &Path,
    settings: &JiraSettings,
    accounts: &Accounts,
) -> Result<(), AppError> {
    let _guard = locked();
    let stored = Stored {
        settings: settings.clone(),
        ..decode(read_doc(dir)?.unwrap_or_default())?
    };
    write_doc(dir, encode(&stored, accounts)?)
}

/// FR-22, *Remove*: this connection's mappings, options and stage table, and no other's. Run before the
/// connection itself goes (FR-8), so that an interrupted Remove leaves a connection without
/// mappings, never mappings without a connection.
pub fn forget_connection(dir: &Path, id: &str, accounts: &Accounts) -> Result<(), AppError> {
    let _guard = locked();
    let Some(doc) = read_doc(dir)? else {
        return Ok(());
    };
    let mut stored = decode(doc)?;
    // An older version's rows are this connection's too, when the migration could not be written.
    let mut changed = !stored.migrated && attach(&mut stored, accounts);
    changed |= bridge_settings::attach(&mut stored.cohorte, accounts.heir());
    changed |= bridge_settings::forget(&mut stored.cohorte, id);
    let s = &mut stored.settings;
    let before = s.mappings.len() + s.connections.len();
    s.mappings
        .retain(|m| m.connection_id.as_deref() != Some(id));
    s.connections.retain(|o| o.connection_id != id);
    changed |= s.mappings.len() + s.connections.len() != before;
    if !changed {
        return Ok(());
    }
    write_doc(dir, encode(&stored, accounts)?)
}

/// The other writer of `jira.json` (jira-cohorte-bridge JI-12): replaces one top-level `key` with
/// what `f` returns from its current value, keeping every other key. A missing file starts empty;
/// a file that is not a JSON object is refused, never overwritten.
pub(super) fn update_key(
    dir: &Path,
    key: &str,
    f: impl FnOnce(Option<Value>) -> Result<Value, AppError>,
) -> Result<(), AppError> {
    let _guard = locked();
    let mut doc = read_doc(dir)?.unwrap_or_default();
    let value = f(doc.remove(key))?;
    doc.insert(key.to_string(), value);
    write_doc(dir, doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::{mapped, saved, Tmp};

    const A: &str = "acme.atlassian.net";
    const B: &str = "client-b.atlassian.net";

    fn accounts(ids: &[(&str, &str)], old: Option<&str>) -> Accounts {
        Accounts {
            all: ids.iter().map(|(id, site)| saved(id, site)).collect(),
            old: old.map(str::to_string),
        }
    }

    /// `jira.json` as the version before the connections writes it.
    fn todays() -> Value {
        json!({
            "enabled": true,
            "mappings": [
                { "jiraProjectKey": "ORB", "projectId": "p1", "baseBranch": "develop" },
                { "jiraProjectKey": "DOC", "projectId": "p1" }
            ],
            "jql": "assignee = currentUser()",
            "branchTemplate": "{key}",
            "sessionNameTemplate": "{key} {slug}",
            "criteriaSource": { "kind": "field", "fieldId": "customfield_10042" },
            "writes": {
                "startTransition": false, "startStatus": "En cours",
                "handBackTransition": true, "handBackStatus": "En revue",
                "handBackComment": true, "worklog": true
            },
            "cohorte": { "enabled": true, "stages": [{ "group": "done", "status": "Terminé" }], "tableSaved": true }
        })
    }

    fn put(dir: &Path, doc: &Value) {
        std::fs::write(dir.join(SETTINGS_FILE), doc.to_string()).unwrap();
    }

    fn on_disk(dir: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(dir.join(SETTINGS_FILE)).unwrap()).unwrap()
    }

    fn owners(s: &JiraSettings) -> Vec<(&str, Option<&str>)> {
        s.mappings
            .iter()
            .map(|m| (m.jira_project_key.as_str(), m.connection_id.as_deref()))
            .collect()
    }

    fn options(id: &str, start: &str) -> JiraConnectionOptions {
        JiraConnectionOptions {
            connection_id: id.into(),
            start_status: Some(start.into()),
            ..JiraConnectionOptions::default()
        }
    }

    /// An older version still reads the stage table it saved: the rows it does not list are the
    /// ones it fills in itself.
    fn old_table_stays(doc: &Value) {
        let mirrored = doc["cohorte"]["stages"].as_array().unwrap().iter();
        let mirrored: Vec<&Value> = mirrored.filter(|r| !r["status"].is_null()).collect();
        assert_eq!(mirrored, vec![&todays()["cohorte"]["stages"][0]]);
        assert_eq!(doc["cohorte"]["tableSaved"], json!(true));
    }

    #[test]
    fn migrates_todays_file_and_keeps_cohorte() {
        let dir = Tmp::new();
        put(dir.path(), &todays());
        // Before: the rows are there, attached to nobody, and reading writes nothing.
        let read = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&read), vec![("ORB", None), ("DOC", None)]);
        assert!(read.connections.is_empty());
        assert_eq!(on_disk(dir.path()), todays());

        let who = accounts(&[("a", A), ("b", B)], Some("a"));
        migrate(dir.path(), &who).unwrap();
        let s = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&s), vec![("ORB", Some("a")), ("DOC", Some("a"))]);
        assert_eq!(s.mappings[0].base_branch.as_deref(), Some("develop"));
        assert!(s.mappings.iter().all(|m| m.jql.is_none()));
        assert_eq!(
            s.connections,
            vec![JiraConnectionOptions {
                connection_id: "a".into(),
                criteria_source: CriteriaSource::Field {
                    field_id: "customfield_10042".into()
                },
                start_status: Some("En cours".into()),
                hand_back_status: Some("En revue".into()),
            }]
        );
        assert_eq!(s.jql, "assignee = currentUser()");
        assert_eq!(s.branch_template, "{key}");
        assert_eq!(s.session_name_template, "{key} {slug}");
        assert!(s.enabled && !s.writes.start_transition && s.writes.worklog);

        // Every key an older version reads is as it was, `cohorte` included.
        let after = on_disk(dir.path());
        for (key, value) in todays().as_object().unwrap() {
            if key != "cohorte" {
                assert_eq!(&after[key], value, "{key}");
            }
        }
        assert_eq!(after["cohorte"]["enabled"], json!(true));
        old_table_stays(&after);
        // Done: another start writes nothing.
        migrate(dir.path(), &who).unwrap();
        assert_eq!(on_disk(dir.path()), after);
    }

    #[test]
    fn migrates_again_after_an_older_save() {
        let dir = Tmp::new();
        put(dir.path(), &todays());
        let who = accounts(&[("a", A)], Some("a"));
        migrate(dir.path(), &who).unwrap();
        // An older version saved: the keys it does not know are gone, and it changed its own.
        let mut older = todays();
        older["mappings"] = json!([{ "jiraProjectKey": "NEW", "projectId": "p2" }]);
        older["writes"]["startStatus"] = json!("Doing");
        put(dir.path(), &older);
        migrate(dir.path(), &who).unwrap();
        let s = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&s), vec![("NEW", Some("a"))]);
        assert_eq!(s.connections[0].start_status.as_deref(), Some("Doing"));
        old_table_stays(&on_disk(dir.path()));
    }

    #[test]
    fn without_an_old_connection_only_a_single_one_inherits() {
        // Nobody yet: it waits, the file as it was.
        let dir = Tmp::new();
        put(dir.path(), &todays());
        migrate(dir.path(), &Accounts::default()).unwrap();
        assert_eq!(on_disk(dir.path()), todays());

        // Two, and nothing says which: kept unattached, options included.
        migrate(dir.path(), &accounts(&[("a", A), ("b", B)], None)).unwrap();
        let s = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&s), vec![("ORB", None), ("DOC", None)]);
        assert!(s.connections.is_empty());
        assert_eq!(on_disk(dir.path())["mappings"], json!([]));

        // One left at a later start: they are its own, and nothing was lost.
        migrate(dir.path(), &accounts(&[("b", B)], None)).unwrap();
        let s = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&s), vec![("ORB", Some("b")), ("DOC", Some("b"))]);
        assert_eq!(s.connections[0].start_status.as_deref(), Some("En cours"));
        assert!(on_disk(dir.path()).get(UNATTACHED_OPTIONS).is_none());
        // It is not the old connection: an older version sees none of it.
        assert_eq!(on_disk(dir.path())["mappings"], json!([]));
    }

    #[test]
    fn a_save_before_any_connection_loses_nothing() {
        let dir = Tmp::new();
        put(dir.path(), &todays());
        let mut s = load_settings(dir.path()).unwrap();
        s.jql = "x = 1".into();
        save_settings(dir.path(), &s, &Accounts::default()).unwrap();
        assert_eq!(load_settings(dir.path()).unwrap(), s);
        // The first connection gets the rows, and the options this version could not show yet.
        migrate(dir.path(), &accounts(&[("a", A)], None)).unwrap();
        let s = load_settings(dir.path()).unwrap();
        assert_eq!(owners(&s), vec![("ORB", Some("a")), ("DOC", Some("a"))]);
        assert_eq!(s.connections[0].start_status.as_deref(), Some("En cours"));
        assert_eq!(s.jql, "x = 1");
    }

    #[test]
    fn a_row_that_would_break_the_rules_stays_unattached() {
        let dir = Tmp::new();
        let unattached = |key: &str, project: &str| JiraProjectMapping {
            connection_id: None,
            ..mapped("", key, project)
        };
        let s = JiraSettings {
            mappings: vec![
                mapped("a", "ORB", "p1"),
                mapped("b", "WEB", "p2"),
                unattached("ORB", "p3"), // ORB of A is mapped already
                unattached("WEB", "p2"), // WEB of two sites in one Francois project
                unattached("WEB", "p4"),
            ],
            ..JiraSettings::default()
        };
        let who = accounts(&[("a", A), ("b", B)], Some("a"));
        save_settings(dir.path(), &s, &who).unwrap();
        migrate(dir.path(), &who).unwrap();
        assert_eq!(
            owners(&load_settings(dir.path()).unwrap()),
            vec![
                ("ORB", Some("a")),
                ("WEB", Some("b")),
                ("ORB", None),
                ("WEB", None),
                ("WEB", Some("a")),
            ]
        );
    }

    #[test]
    fn old_keys_project_the_old_connection_only() {
        let dir = Tmp::new();
        let mut b = mapped("b", "ORB", "p2");
        b.jql = Some("status = Open".into());
        let mut a = mapped("a", "ORB", "p1");
        a.jql = Some("status = Done".into());
        a.base_branch = Some("main".into());
        let s = JiraSettings {
            mappings: vec![b, a],
            connections: vec![options("b", "Doing"), options("a", "En cours")],
            ..JiraSettings::default()
        };
        let who = |old| accounts(&[("a", A), ("b", B)], old);
        save_settings(dir.path(), &s, &who(Some("a"))).unwrap();
        let doc = on_disk(dir.path());
        assert_eq!(
            doc["mappings"],
            json!([{ "jiraProjectKey": "ORB", "projectId": "p1", "baseBranch": "main" }])
        );
        assert_eq!(doc["writes"]["startStatus"], "En cours");
        assert_eq!(doc["criteriaSource"]["kind"], "section");
        assert_eq!(doc["associations"].as_array().unwrap().len(), 2);
        // This version reads the new keys, whatever the old ones say.
        assert_eq!(load_settings(dir.path()).unwrap(), s);

        save_settings(dir.path(), &s, &who(None)).unwrap();
        let doc = on_disk(dir.path());
        assert_eq!(doc["mappings"], json!([]));
        assert_eq!(doc["writes"]["startStatus"], Value::Null);
        assert_eq!(load_settings(dir.path()).unwrap(), s);
    }

    /// An older version that connected to B, and saved no settings, names B in `connection.json`:
    /// A's projects would be mirrored to B's site if it found them in the old keys.
    #[test]
    fn the_old_keys_follow_the_old_connection() {
        let dir = Tmp::new();
        let both = |old| accounts(&[("a", A), ("b", B)], Some(old));
        let s = JiraSettings {
            mappings: vec![mapped("a", "ORB", "p1"), mapped("b", "WEB", "p2")],
            connections: vec![options("a", "En cours"), options("b", "Doing")],
            ..JiraSettings::default()
        };
        save_settings(dir.path(), &s, &both("a")).unwrap();
        assert_eq!(on_disk(dir.path())["mappings"][0]["jiraProjectKey"], "ORB");
        migrate(dir.path(), &both("b")).unwrap();
        let doc = on_disk(dir.path());
        assert_eq!(
            doc["mappings"],
            json!([{ "jiraProjectKey": "WEB", "projectId": "p2" }])
        );
        assert_eq!(doc["writes"]["startStatus"], "Doing");
        assert_eq!(load_settings(dir.path()).unwrap(), s);
        migrate(dir.path(), &both("b")).unwrap();
        assert_eq!(on_disk(dir.path()), doc);
    }

    #[test]
    fn removing_a_connection_keeps_the_others_mappings() {
        let dir = Tmp::new();
        let who = accounts(&[("a", A), ("b", B)], Some("a"));
        forget_connection(dir.path(), "a", &who).unwrap();
        assert!(!dir.path().join(SETTINGS_FILE).exists());

        let cohorte = json!({ "enabled": true });
        update_key(dir.path(), "cohorte", |_| Ok(cohorte.clone())).unwrap();
        let unattached = JiraProjectMapping {
            connection_id: None,
            ..mapped("", "OLD", "p3")
        };
        let s = JiraSettings {
            mappings: vec![
                mapped("a", "ORB", "p1"),
                mapped("b", "WEB", "p2"),
                unattached.clone(),
            ],
            connections: vec![options("a", "En cours"), options("b", "Doing")],
            ..JiraSettings::default()
        };
        save_settings(dir.path(), &s, &who).unwrap();
        forget_connection(dir.path(), "a", &who).unwrap();
        let left = load_settings(dir.path()).unwrap();
        assert_eq!(left.mappings, vec![mapped("b", "WEB", "p2"), unattached]);
        assert_eq!(left.connections, vec![options("b", "Doing")]);
        let doc = on_disk(dir.path());
        assert_eq!(doc["mappings"], json!([]));
        assert_eq!(doc["cohorte"], cohorte);
        // Again (an interrupted Remove): nothing left to do.
        forget_connection(dir.path(), "a", &who).unwrap();
        assert_eq!(on_disk(dir.path()), doc);
    }

    #[test]
    fn persisted_settings_round_trip_and_a_missing_file_is_the_defaults() {
        let dir = Tmp::new();
        let load = || load_settings(dir.path()).unwrap();
        assert_eq!(load(), JiraSettings::default());
        let mut own = mapped("a", "A_1", "p1");
        own.base_branch = Some("develop".into());
        own.jql = Some("project = A_1".into());
        let mut s = JiraSettings {
            enabled: false,
            mappings: vec![own],
            branch_template: "{key}".into(),
            connections: vec![options("a", "En cours")],
            ..JiraSettings::default()
        };
        s.writes.worklog = true;
        let who = accounts(&[("a", A)], None);
        save_settings(dir.path(), &s, &who).unwrap();
        assert_eq!(load(), s);
        // Overwrite in place, and no temp file is left behind.
        save_settings(dir.path(), &JiraSettings::default(), &who).unwrap();
        assert_eq!(load(), JiraSettings::default());
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec![SETTINGS_FILE.to_string()]);
    }

    #[test]
    fn a_file_that_is_not_settings_is_refused_and_stays() {
        let dir = Tmp::new();
        let who = accounts(&[("a", A)], Some("a"));
        for bad in ["not json", "[]", r#"{"associations":3}"#] {
            let path = dir.path().join(SETTINGS_FILE);
            std::fs::write(&path, bad).unwrap();
            for e in [
                load_settings(dir.path()).unwrap_err(),
                migrate(dir.path(), &who).unwrap_err(),
                save_settings(dir.path(), &JiraSettings::default(), &who).unwrap_err(),
                forget_connection(dir.path(), "a", &who).unwrap_err(),
            ] {
                assert_eq!(e.code, ErrorCode::Internal, "{bad}");
            }
            assert_eq!(std::fs::read_to_string(&path).unwrap(), bad);
        }
    }
}
