//! jira-cohorte-bridge §4.5 (JI-12, FRAN-39): Settings › Jira › **With cohorte** on the core side.
//!
//! The model is `contract/jira-cohorte-bridge.ts` `JiraCohorteSettings`, stored under the
//! `cohorte` key of `jira.json` (decision 2026-08-17) and read/written only by
//! `jira_cohorte_settings` / `jira_save_cohorte_settings`. `jira_save_settings` keeps the key it
//! does not model (`settings_file::save_settings`), and both saves share one file lock.
//!
//! **Accessors for the next layers** — JI-10 (the mirror) and JI-11 (checkpoints) call these
//! on a settings value read from disk at the moment they need it (`commands::cohorte_settings`),
//! never a cached copy. That is how *a change of the table applies to the next stage change,
//! without rewriting the past*: a save writes `jira.json` › `cohorte` and nothing else — no Jira
//! call, no mirror memory, no event.
//!
//! **One table per connection** (jira-multi-account FR-52), under `cohorte.tables`; the switches
//! are for every connection. `cohorte.stages` and `cohorte.tableSaved`, what an older version
//! reads, are still written as the old connection's table alone (its FR-27), and read only where
//! `tables` is missing ([`attach`]).
//!  * [`JiraCohorteSettings::bridge_enabled`] — FR-22 (FR-1's switch)
//!  * [`JiraCohorteSettings::table`] — a connection's own table
//!  * [`JiraCohorteTable::status_for`] — FR-12/FR-14: the saved Jira status for a group
//!  * [`JiraCohorteTable::posts`] — FR-15: the group's *also posts*
//!  * [`JiraCohorteSettings::todo_counts_as_validated`] — FR-23 / FR-9 step 2
//!  * [`JiraCohorteSettings::offer_cohorte_first`] — FR-23 / FR-7
//!  * [`JiraCohorteTable::posts_cp1_plan`] — FR-23 (= `posts(Working)`)

use super::settings_file::Accounts;
use super::SETTINGS_FILE;
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::Path;

/// A saved status name is a Jira status name; this is the same cap `jira_save_settings` uses.
const STATUS_MAX: usize = 255;

// ---------- contract mirror (contract/jira-cohorte-bridge.ts) ----------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StageGroup {
    Intake,
    Backlog,
    Working,
    Review,
    Done,
    Rejected,
}

impl StageGroup {
    pub const ALL: [StageGroup; 6] = [
        StageGroup::Intake,
        StageGroup::Backlog,
        StageGroup::Working,
        StageGroup::Review,
        StageGroup::Done,
        StageGroup::Rejected,
    ];

    /// FR-12 *also posts*: working (the CP1 plan, off), review (the PR link), rejected
    ///  (the reason). The others post nothing.
    pub fn default_post(self) -> Option<bool> {
        match self {
            StageGroup::Working => Some(false),
            StageGroup::Review | StageGroup::Rejected => Some(true),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StageMapping {
    pub group: StageGroup,
    /// `None` = not mirrored. FR-12's names are *names to look for* when the table is first shown
    /// (the frontend's preselection, saved by the user), never written blind (jira-tickets
    /// §10.10), so the core's default is not mirrored.
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post: Option<bool>,
}

/// contract `JiraCohorteTable`: the stage → status table of one connection.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraCohorteTable {
    pub connection_id: String,
    #[serde(default, deserialize_with = "known_rows")]
    pub stages: Vec<StageMapping>,
    /// The table has been saved at least once. Until then Settings preselects it from the
    /// workflow's names (FR-12) — so a table the user deliberately set to *not mirrored*
    /// everywhere is never re-preselected. Once true, a save cannot clear it.
    #[serde(default)]
    pub table_saved: bool,
}

/// The rows of the groups this build knows. A table saved against cohorte 4 has an `acceptance`
/// row: it is dropped, and the rest of the table is kept as the user saved it.
fn known_rows<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<StageMapping>, D::Error> {
    let rows = Vec::<Value>::deserialize(d)?;
    let known = |v: &Value| v.get("group") != Some(&json!("acceptance"));
    rows.into_iter()
        .filter(known)
        .map(|v| serde_json::from_value(v).map_err(serde::de::Error::custom))
        .collect()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraCohorteSettings {
    pub enabled: bool,
    /// At most one per connection. A connection without one mirrors nothing.
    pub tables: Vec<JiraCohorteTable>,
    pub todo_counts_as_validated: bool,
    pub offer_cohorte_first: bool,
}

impl Default for JiraCohorteSettings {
    fn default() -> Self {
        JiraCohorteSettings {
            enabled: true,
            tables: Vec::new(),
            todo_counts_as_validated: true,
            offer_cohorte_first: true,
        }
    }
}

// ---------- accessors (one per concern, for JI-10 / JI-11) ----------

impl JiraCohorteTable {
    /// The table nobody saved: nothing is mirrored.
    pub fn unsaved(connection_id: &str) -> JiraCohorteTable {
        JiraCohorteTable {
            connection_id: connection_id.to_string(),
            stages: StageGroup::ALL
                .iter()
                .map(|g| canonical_row(*g, None, None))
                .collect(),
            table_saved: false,
        }
    }

    fn row(&self, group: StageGroup) -> Option<&StageMapping> {
        self.stages.iter().find(|m| m.group == group)
    }

    /// FR-12/FR-14: the saved Jira status name for `group`; `None` = not mirrored. Several groups
    /// may name the same status (many stages, one status).
    pub fn status_for(&self, group: StageGroup) -> Option<&str> {
        self.row(group).and_then(|m| m.status.as_deref())
    }

    /// FR-15: whether `group` also posts its comment. Always false for a group without one.
    pub fn posts(&self, group: StageGroup) -> bool {
        group.default_post().is_some() && self.row(group).and_then(|m| m.post) == Some(true)
    }

    /// FR-23: *Post the CP1 plan on the ticket* — the working group's *also posts*.
    pub fn posts_cp1_plan(&self) -> bool {
        self.posts(StageGroup::Working)
    }

    /// What any reader sees, whatever the file held: exactly six rows in FR-12 order, blank or
    /// unusable statuses ⇒ not mirrored, `post` only on the three groups that have one. The first
    /// row of a group wins; a missing group is its default row.
    fn normalised(mut self) -> JiraCohorteTable {
        self.stages = StageGroup::ALL
            .iter()
            .map(|g| match self.row(*g) {
                Some(m) => canonical_row(*g, clean_status(&m.status).unwrap_or(None), m.post),
                None => canonical_row(*g, None, None),
            })
            .collect();
        self
    }
}

impl JiraCohorteSettings {
    /// FR-22: the bridge switch. Off ⇒ FR-1 is false everywhere.
    pub fn bridge_enabled(&self) -> bool {
        self.enabled
    }

    /// jira-multi-account FR-52: this connection's own table, never another one's.
    pub fn table(&self, connection_id: &str) -> JiraCohorteTable {
        self.tables
            .iter()
            .find(|t| t.connection_id == connection_id)
            .cloned()
            .unwrap_or_else(|| JiraCohorteTable::unsaved(connection_id))
    }

    /// FR-23 / FR-9 step 2: a Jira ticket in To Do counts as validated (skip CP0).
    pub fn todo_counts_as_validated(&self) -> bool {
        self.todo_counts_as_validated
    }

    /// FR-23 / FR-7: *Through cohorte* is the picker's default.
    pub fn offer_cohorte_first(&self) -> bool {
        self.offer_cohorte_first
    }
}

// ---------- normalisation + validation ----------

fn invalid(field: &str, message: impl Into<String>) -> AppError {
    AppError::with_detail(ErrorCode::InvalidInput, message, json!({ "field": field }))
}

/// A status name as saved: trimmed, blank ⇒ not mirrored. `Err` for a name no workflow has.
fn clean_status(s: &Option<String>) -> Result<Option<String>, ()> {
    let Some(s) = s.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if s.chars().count() > STATUS_MAX || s.chars().any(char::is_control) {
        return Err(());
    }
    Ok(Some(s.to_string()))
}

fn canonical_row(group: StageGroup, status: Option<String>, post: Option<bool>) -> StageMapping {
    StageMapping {
        group,
        status,
        post: group.default_post().map(|d| post.unwrap_or(d)),
    }
}

/// `jira_save_cohorte_settings` (FR-21–FR-23, jira-multi-account FR-52): one table per connection
/// that exists, each with exactly one row per group, any order; a status name trimmed (blank ⇒ not
/// mirrored) and refused when it cannot be a status name. The same status on several groups is
/// valid. `post` on a group without one is dropped. `tableSaved` only ever goes false → true
/// (`previous` is what is on disk).
pub fn validate(
    input: &JiraCohorteSettings,
    previous: &JiraCohorteSettings,
    accounts: &Accounts,
) -> Result<JiraCohorteSettings, AppError> {
    let mut tables: Vec<JiraCohorteTable> = Vec::with_capacity(input.tables.len());
    for t in &input.tables {
        let id = &t.connection_id;
        if !accounts.all.iter().any(|c| c.id == *id) {
            return Err(super::connections::not_found(id));
        }
        if tables.iter().any(|o| o.connection_id == *id) {
            return Err(invalid("tables", "There is one table per Jira account."));
        }
        let mut stages = Vec::with_capacity(StageGroup::ALL.len());
        for g in StageGroup::ALL {
            let mut rows = t.stages.iter().filter(|m| m.group == g);
            let (Some(row), None) = (rows.next(), rows.next()) else {
                return Err(invalid(
                    "tables",
                    "A table needs exactly one row per stage.",
                ));
            };
            let status = clean_status(&row.status)
                .map_err(|()| invalid("tables", "That is not a Jira status name."))?;
            stages.push(canonical_row(g, status, row.post));
        }
        tables.push(JiraCohorteTable {
            connection_id: id.clone(),
            stages,
            table_saved: t.table_saved || previous.table(id).table_saved,
        });
    }
    Ok(JiraCohorteSettings {
        tables,
        ..input.clone()
    })
}

// ---------- jira.json › cohorte ----------

const TABLES: &str = "tables";
/// The table of an older version, while no connection can be given it.
const UNATTACHED: &str = "unattachedTable";

fn read_object(dir: &Path) -> Option<Map<String, Value>> {
    let raw = std::fs::read(dir.join(SETTINGS_FILE)).ok()?;
    match serde_json::from_slice(&raw).ok()? {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

fn decode(cohorte: Value) -> JiraCohorteSettings {
    let mut s: JiraCohorteSettings = serde_json::from_value(cohorte).unwrap_or_default();
    s.tables = s
        .tables
        .into_iter()
        .map(JiraCohorteTable::normalised)
        .collect();
    s
}

/// `jira.json` › `cohorte` — missing file, missing key or a key that does not parse ⇒ defaults
/// (the bridge is then on, per FR-22's default). Never fails: an unreadable bridge setting must
/// not take `jira-tickets` down with it. Every table is normalised.
pub fn load_cohorte_settings(dir: &Path) -> JiraCohorteSettings {
    read_object(dir)
        .and_then(|mut m| m.remove("cohorte"))
        .map(decode)
        .unwrap_or_default()
}

/// `stages` + `tableSaved`, as an older version keeps its one table. `None` when it has none.
fn old_table(cohorte: &Map<String, Value>) -> Option<JiraCohorteTable> {
    let stages = cohorte.get("stages")?.clone();
    let table = JiraCohorteTable {
        connection_id: String::new(),
        stages: known_rows(stages).ok()?,
        table_saved: cohorte.get("tableSaved") == Some(&json!(true)),
    };
    Some(table.normalised())
}

fn put(cohorte: &mut Map<String, Value>, tables: &[JiraCohorteTable]) {
    cohorte.insert(TABLES.into(), json!(tables));
}

/// jira-multi-account FR-52's migration, by FR-28's rule and at its time: where `tables` is
/// missing (a file from before, or one an older version saved), the old table becomes `heir`'s.
/// Without an heir nothing is guessed: it waits. True when something changed.
pub(super) fn attach(cohorte: &mut Option<Value>, heir: Option<&str>) -> bool {
    let (Some(Value::Object(c)), Some(heir)) = (cohorte, heir) else {
        return false;
    };
    let has_tables = c.contains_key(TABLES);
    if !has_tables && !c.contains_key("stages") {
        return false; // no table was ever saved
    }
    let waiting = c
        .remove(UNATTACHED)
        .and_then(|v| serde_json::from_value::<JiraCohorteTable>(v).ok());
    let mut tables = decode(Value::Object(c.clone())).tables;
    let old = if has_tables {
        if waiting.is_none() {
            return false;
        }
        waiting
    } else {
        old_table(c)
    };
    if let Some(t) = old.filter(|_| !tables.iter().any(|t| t.connection_id == heir)) {
        tables.push(JiraCohorteTable {
            connection_id: heir.to_string(),
            ..t
        });
    }
    put(c, &tables);
    true
}

/// *Remove* (jira-multi-account FR-8): this connection's table, and no other's.
pub(super) fn forget(cohorte: &mut Option<Value>, id: &str) -> bool {
    let Some(Value::Object(c)) = cohorte else {
        return false;
    };
    let mut tables = decode(Value::Object(c.clone())).tables;
    let before = tables.len();
    tables.retain(|t| t.connection_id != id);
    if tables.len() == before {
        return false;
    }
    put(c, &tables);
    true
}

/// jira-multi-account FR-27: what an older version reads, as the old connection alone has it.
pub(super) fn project(cohorte: &mut Option<Value>, old: Option<&str>) {
    let Some(Value::Object(c)) = cohorte else {
        return;
    };
    if !c.contains_key(TABLES) {
        return; // not migrated yet: those keys are still the only ones
    }
    let t = decode(Value::Object(c.clone())).table(old.unwrap_or_default());
    c.insert("stages".into(), json!(t.stages));
    c.insert("tableSaved".into(), json!(t.table_saved));
}

/// Validates against what is on disk and writes **only** `jira.json` › `cohorte`, atomically,
/// through `settings_file.rs` (the one writer of `jira.json`, under the lock `jira_save_settings`
/// also takes); every other key is kept as it is. A `jira.json` that exists but is not a JSON
/// object is refused rather than overwritten.
pub fn save_cohorte_settings(
    dir: &Path,
    input: &JiraCohorteSettings,
    accounts: &Accounts,
) -> Result<JiraCohorteSettings, AppError> {
    let mut saved = None;
    super::settings_file::update_key(dir, "cohorte", |mut old| {
        attach(&mut old, accounts.heir());
        // A table nobody could be given yet is kept for whoever it turns out to be.
        let waiting = match &old {
            Some(Value::Object(c)) if c.contains_key(TABLES) => c.get(UNATTACHED).cloned(),
            Some(Value::Object(c)) => old_table(c).map(|t| json!(t)),
            _ => None,
        };
        let previous = old.map(decode).unwrap_or_default();
        let mut clean = validate(input, &previous, accounts)?;
        // Nothing but *Remove* deletes a table: one the caller does not name is one it never saw,
        // having read these settings before the table was migrated or another window added it.
        for t in previous.tables {
            let known = accounts.all.iter().any(|c| c.id == t.connection_id);
            let named = |o: &JiraCohorteTable| o.connection_id == t.connection_id;
            if known && !clean.tables.iter().any(named) {
                clean.tables.push(t);
            }
        }
        let mut value = serde_json::to_value(&clean)
            .map_err(|_| AppError::new(ErrorCode::Internal, "Could not encode the settings."))?;
        if let Some(waiting) = waiting {
            value[UNATTACHED] = waiting;
        }
        saved = Some(clean);
        let mut value = Some(value);
        project(&mut value, accounts.old.as_deref());
        Ok(value.unwrap_or_default())
    })?;
    saved.ok_or_else(|| AppError::new(ErrorCode::Internal, "Could not save the settings."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::testutil::saved;
    use crate::jira::{settings_file, JiraSettings};
    use std::slice::from_ref;

    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new() -> TempDir {
            let d = std::env::temp_dir().join(format!("jira-bridge-set-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&d).unwrap();
            TempDir(d)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn with_status(mut t: JiraCohorteTable, g: StageGroup, status: &str) -> JiraCohorteTable {
        t.stages.iter_mut().find(|m| m.group == g).unwrap().status = Some(status.into());
        t
    }

    fn empty() -> JiraCohorteTable {
        JiraCohorteTable::unsaved("a")
    }

    fn of(tables: &[JiraCohorteTable]) -> JiraCohorteSettings {
        JiraCohorteSettings {
            tables: tables.to_vec(),
            ..Default::default()
        }
    }

    /// The accounts `a` (the old connection) and `b`.
    fn who() -> Accounts {
        Accounts {
            all: vec![
                saved("a", "acme.atlassian.net"),
                saved("b", "client-b.atlassian.net"),
            ],
            old: Some("a".into()),
        }
    }

    /// One account's table, checked against what it was.
    fn check(t: &JiraCohorteTable, was: &JiraCohorteTable) -> Result<JiraCohorteTable, AppError> {
        validate(&of(from_ref(t)), &of(from_ref(was)), &who()).map(|s| s.table("a"))
    }

    fn on_disk(dir: &TempDir) -> Value {
        serde_json::from_slice(&std::fs::read(dir.0.join(SETTINGS_FILE)).unwrap()).unwrap()
    }

    fn field(e: &AppError) -> Option<&str> {
        e.detail.as_ref()?.get("field")?.as_str()
    }

    #[test]
    fn settings_default_on_and_read_tolerantly() {
        let d = JiraCohorteSettings::default();
        assert!(d.enabled && d.todo_counts_as_validated && d.offer_cohorte_first);
        assert!(d.tables.is_empty());
        // An account without a table: nothing mirrored, nothing saved.
        let t = d.table("a");
        assert!(!t.table_saved && t.stages.len() == 6);
        assert!(t.stages.iter().all(|m| m.status.is_none()));
        let v = serde_json::to_value(of(&[t])).unwrap();
        assert_eq!(v["tables"][0]["connectionId"], "a");
        assert_eq!(
            v["tables"][0]["stages"][2],
            json!({"group": "working", "status": null, "post": false})
        );
        assert_eq!(
            v["tables"][0]["stages"][0],
            json!({"group": "intake", "status": null})
        );
        assert_eq!(v["tables"][0]["tableSaved"], json!(false));
        assert_eq!(v["todoCountsAsValidated"], json!(true));

        let dir = TempDir::new();
        assert_eq!(load_cohorte_settings(&dir.0), d);
        let p = dir.0.join(SETTINGS_FILE);
        std::fs::write(&p, r#"{"jql":"x","cohorte":{"enabled":false}}"#).unwrap();
        let off = load_cohorte_settings(&dir.0);
        assert!(!off.enabled && off.offer_cohorte_first);
        std::fs::write(&p, r#"{"cohorte":"garbage"}"#).unwrap();
        assert_eq!(load_cohorte_settings(&dir.0), d);
    }

    #[test]
    fn a_hand_edited_table_reads_as_six_canonical_rows() {
        let dir = TempDir::new();
        std::fs::write(
            dir.0.join(SETTINGS_FILE),
            r#"{"cohorte":{"tables":[{"connectionId":"a","stages":[
                {"group":"done","status":"  Terminé "},
                {"group":"backlog","status":"   ","post":true},
                {"group":"done","status":"second wins nothing"},
                {"group":"review","status":"In Review"}
            ]}]}}"#,
        )
        .unwrap();
        let s = load_cohorte_settings(&dir.0).table("a");
        let groups: Vec<StageGroup> = s.stages.iter().map(|m| m.group).collect();
        assert_eq!(groups, StageGroup::ALL.to_vec());
        assert_eq!(s.status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(s.status_for(StageGroup::Backlog), None);
        assert_eq!(s.stages[1].post, None, "backlog has no also-posts");
        assert_eq!(s.status_for(StageGroup::Review), Some("In Review"));
        assert!(s.posts(StageGroup::Review), "a missing post is the default");
        assert_eq!(s.status_for(StageGroup::Working), None);
    }

    /// Saved by a version that followed cohorte 4: an `acceptance` row and the CP4 switch.
    #[test]
    fn a_table_saved_against_cohorte_4_keeps_everything_but_acceptance() {
        let rows = json!([
            {"group": "intake", "status": null}, {"group": "backlog", "status": "À faire"},
            {"group": "working", "status": "En cours", "post": true},
            {"group": "review", "status": "En revue", "post": false},
            {"group": "acceptance", "status": "Recette", "post": true},
            {"group": "done", "status": "Terminé"},
            {"group": "rejected", "status": "Abandonné", "post": true}
        ]);
        let dir = TempDir::new();
        let write = |cohorte: Value| {
            let doc = json!({ "cohorte": cohorte }).to_string();
            std::fs::write(dir.0.join(SETTINGS_FILE), doc).unwrap();
        };
        write(
            json!({"enabled": true, "todoCountsAsValidated": false, "cp4FromJira": false,
            "tables": [{"connectionId": "a", "stages": rows, "tableSaved": true}]}),
        );
        let s = load_cohorte_settings(&dir.0);
        assert!(!s.todo_counts_as_validated());
        let t = s.table("a");
        assert!(t.table_saved && t.stages.len() == 6);
        assert_eq!(t.status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(t.status_for(StageGroup::Review), Some("En revue"));
        assert!(t.posts_cp1_plan() && !t.posts(StageGroup::Review));
        // What was read can be saved again as it is.
        assert_eq!(validate(&s, &s, &who()).unwrap(), s);

        // The one table of an older version still, before the accounts.
        let mut old = Some(json!({"stages": rows, "tableSaved": true}));
        assert!(attach(&mut old, Some("a")));
        let t = decode(old.unwrap()).table("a");
        assert_eq!(t.status_for(StageGroup::Rejected), Some("Abandonné"));
    }

    #[test]
    fn accessors_answer_one_concern_each() {
        let mut s = with_status(empty(), StageGroup::Backlog, "À faire");
        assert_eq!(s.status_for(StageGroup::Backlog), Some("À faire"));
        assert_eq!(s.status_for(StageGroup::Intake), None);
        assert!(!s.posts_cp1_plan(), "Post the CP1 plan is off by default");
        assert!(s.posts(StageGroup::Review) && s.posts(StageGroup::Rejected));
        assert!(!s.posts(StageGroup::Done) && !s.posts(StageGroup::Intake));
        s.stages[2].post = Some(true);
        assert!(s.posts_cp1_plan());
        // A stray post on a group without one is never honoured.
        s.stages[4].post = Some(true);
        assert!(!s.posts(StageGroup::Done));
        let mut s = of(&[s]);
        s.enabled = false;
        s.todo_counts_as_validated = false;
        s.offer_cohorte_first = false;
        assert!(!s.bridge_enabled());
        assert!(!s.todo_counts_as_validated() && !s.offer_cohorte_first());
    }

    #[test]
    fn many_stages_may_map_to_one_status() {
        let mut s = empty();
        for g in [StageGroup::Working, StageGroup::Review] {
            s = with_status(s, g, "En cours");
        }
        let clean = check(&s, &empty()).unwrap();
        assert_eq!(clean.status_for(StageGroup::Working), Some("En cours"));
        assert_eq!(clean.status_for(StageGroup::Review), Some("En cours"));
    }

    #[test]
    fn the_table_needs_exactly_one_row_per_group() {
        let base = empty();
        let mut missing = base.clone();
        missing.stages.pop();
        assert_eq!(field(&check(&missing, &base).unwrap_err()), Some("tables"));
        let mut dup = base.clone();
        dup.stages.push(dup.stages[0].clone());
        assert_eq!(field(&check(&dup, &base).unwrap_err()), Some("tables"));
        // Any order is accepted and saved in FR-12 order.
        let mut shuffled = base.clone();
        shuffled.stages.reverse();
        assert_eq!(check(&shuffled, &base).unwrap().stages, base.stages);
    }

    #[test]
    fn statuses_are_trimmed_and_checked() {
        let base = empty();
        let s = with_status(base.clone(), StageGroup::Done, "  Done ");
        assert_eq!(
            check(&s, &base).unwrap().status_for(StageGroup::Done),
            Some("Done")
        );
        let blank = with_status(base.clone(), StageGroup::Done, "  ");
        assert_eq!(
            check(&blank, &base).unwrap().status_for(StageGroup::Done),
            None
        );
        let ctl = with_status(base.clone(), StageGroup::Done, "Do\nne");
        assert_eq!(field(&check(&ctl, &base).unwrap_err()), Some("tables"));
        let long = with_status(base.clone(), StageGroup::Done, &"x".repeat(256));
        assert_eq!(field(&check(&long, &base).unwrap_err()), Some("tables"));
    }

    #[test]
    fn post_is_kept_only_where_the_group_has_one() {
        let base = empty();
        let mut s = base.clone();
        s.stages[1].post = Some(true); // backlog
        s.stages[2].post = None; // working: default (off)
        s.stages[3].post = Some(false); // review switched off
        let clean = check(&s, &base).unwrap();
        assert_eq!(clean.stages[1].post, None);
        assert_eq!(clean.stages[2].post, Some(false));
        assert_eq!(clean.stages[3].post, Some(false));
    }

    #[test]
    fn table_saved_only_ever_turns_on() {
        let on = JiraCohorteTable {
            table_saved: true,
            ..empty()
        };
        let off = empty();
        assert!(check(&off, &on).unwrap().table_saved);
        assert!(check(&on, &off).unwrap().table_saved);
        assert!(!check(&off, &off).unwrap().table_saved);
    }

    #[test]
    fn saving_writes_only_the_cohorte_key_and_touches_nothing_else() {
        let dir = TempDir::new();
        let jira = r#"{"enabled":true,"jql":"project = X","mappings":[]}"#;
        std::fs::write(dir.0.join(SETTINGS_FILE), jira).unwrap();
        // The mirror memory is the past: a table change must not rewrite it.
        let memory = br#"{"10001":{"lastGroup":"working","lastMirroredStatus":"In Progress"}}"#;
        std::fs::write(dir.0.join("jira-bridge.json"), memory).unwrap();

        let s = of(&[with_status(empty(), StageGroup::Working, "En cours")]);
        let saved = save_cohorte_settings(&dir.0, &s, &who()).unwrap();
        assert_eq!(saved, s);

        let doc: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.0.join(SETTINGS_FILE)).unwrap()).unwrap();
        assert_eq!(doc["jql"], json!("project = X"));
        assert_eq!(doc["enabled"], json!(true));
        assert_eq!(
            doc["cohorte"]["tables"][0]["stages"][2]["status"],
            json!("En cours")
        );
        assert_eq!(
            std::fs::read(dir.0.join("jira-bridge.json")).unwrap(),
            memory
        );
        assert_eq!(load_cohorte_settings(&dir.0), saved);
        let entries = std::fs::read_dir(&dir.0).unwrap().count();
        assert_eq!(entries, 2, "no other file appears");
    }

    #[test]
    fn saving_refuses_to_overwrite_a_broken_file_and_creates_a_missing_one() {
        let dir = TempDir::new();
        std::fs::write(dir.0.join(SETTINGS_FILE), b"not json").unwrap();
        let e = save_cohorte_settings(&dir.0, &of(&[]), &who()).unwrap_err();
        assert_eq!(e.code, ErrorCode::Internal);
        assert_eq!(
            std::fs::read(dir.0.join(SETTINGS_FILE)).unwrap(),
            b"not json"
        );

        let fresh = TempDir::new();
        save_cohorte_settings(&fresh.0, &of(&[]), &who()).unwrap();
        // jira-tickets still reads its own defaults from a file that only holds `cohorte`.
        assert_eq!(
            crate::jira::load_settings(&fresh.0).unwrap(),
            JiraSettings::default()
        );
    }

    #[test]
    fn the_two_saves_never_drop_each_others_keys() {
        let dir = TempDir::new();
        let mut jira = JiraSettings {
            jql: "project = ORB".into(),
            ..Default::default()
        };
        let done = with_status(empty(), StageGroup::Done, "Terminé");
        let table = || load_cohorte_settings(&dir.0).table("a");

        // cohorte, then jira-tickets
        save_cohorte_settings(&dir.0, &of(from_ref(&done)), &who()).unwrap();
        settings_file::save_settings(&dir.0, &jira, &who()).unwrap();
        assert_eq!(table().status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(
            crate::jira::load_settings(&dir.0).unwrap().jql,
            "project = ORB"
        );

        // jira-tickets, then cohorte
        jira.jql = "project = DOC".into();
        settings_file::save_settings(&dir.0, &jira, &who()).unwrap();
        let both = with_status(done, StageGroup::Backlog, "À faire");
        save_cohorte_settings(&dir.0, &of(&[both]), &who()).unwrap();
        assert_eq!(table().status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(table().status_for(StageGroup::Backlog), Some("À faire"));
        assert_eq!(
            crate::jira::load_settings(&dir.0).unwrap().jql,
            "project = DOC"
        );
    }

    // ---------- one table per connection (jira-multi-account FR-52) ----------

    /// `cohorte` as the version before the tables writes it.
    fn before() -> Value {
        let old = with_status(empty(), StageGroup::Done, "Terminé");
        json!({
            "enabled": true, "stages": old.stages, "todoCountsAsValidated": false,
            "offerCohorteFirst": true, "cp4FromJira": true, "tableSaved": true
        })
    }

    fn put_file(dir: &TempDir, doc: &Value) {
        std::fs::write(dir.0.join(SETTINGS_FILE), doc.to_string()).unwrap();
    }

    #[test]
    fn tables_are_per_connection_and_migrate() {
        let dir = TempDir::new();
        // The mappings were migrated by an earlier build; the table was not.
        put_file(&dir, &json!({ "associations": [], "cohorte": before() }));
        assert!(load_cohorte_settings(&dir.0).tables.is_empty());
        settings_file::migrate(&dir.0, &who()).unwrap();
        let s = load_cohorte_settings(&dir.0);
        assert_eq!(s.tables.len(), 1);
        let a = s.table("a");
        assert!(a.table_saved && !s.todo_counts_as_validated);
        assert_eq!(a.status_for(StageGroup::Done), Some("Terminé"));
        // B has none: it mirrors nothing, and never A's names.
        assert_eq!(s.table("b"), JiraCohorteTable::unsaved("b"));
        // What an older version reads is as it was, and a second start writes nothing.
        let after = on_disk(&dir);
        for (key, value) in before().as_object().unwrap() {
            assert_eq!(&after["cohorte"][key], value, "{key}");
        }
        settings_file::migrate(&dir.0, &who()).unwrap();
        assert_eq!(on_disk(&dir), after);

        // B gets its own: A's is untouched, and an older version still sees A's alone.
        let b = with_status(JiraCohorteTable::unsaved("b"), StageGroup::Done, "Closed");
        let both = of(&[a.clone(), b.clone()]);
        save_cohorte_settings(&dir.0, &both, &who()).unwrap();
        let s = load_cohorte_settings(&dir.0);
        assert_eq!((s.table("a"), s.table("b")), (a.clone(), b.clone()));
        assert_eq!(on_disk(&dir)["cohorte"]["stages"], json!(a.stages));

        // Remove takes one table, its own.
        settings_file::forget_connection(&dir.0, "a", &who()).unwrap();
        let s = load_cohorte_settings(&dir.0);
        assert_eq!(s.tables, vec![b]);
        let without_a = Accounts {
            old: None,
            all: vec![saved("b", "client-b.atlassian.net")],
        };
        save_cohorte_settings(&dir.0, &s, &without_a).unwrap();
        assert_eq!(on_disk(&dir)["cohorte"]["stages"], json!(empty().stages));
        assert_eq!(on_disk(&dir)["cohorte"]["tableSaved"], json!(false));
    }

    #[test]
    fn a_removed_accounts_old_table_is_nobody_elses() {
        // Removed before the table could be migrated: it goes with the account it was of.
        let dir = TempDir::new();
        put_file(&dir, &json!({ "associations": [], "cohorte": before() }));
        settings_file::forget_connection(&dir.0, "a", &who()).unwrap();
        let alone = Accounts {
            old: None,
            all: vec![saved("b", "client-b.atlassian.net")],
        };
        settings_file::migrate(&dir.0, &alone).unwrap();
        assert!(load_cohorte_settings(&dir.0).tables.is_empty());
    }

    #[test]
    fn a_table_nobody_can_be_given_waits_for_its_account() {
        let dir = TempDir::new();
        put_file(&dir, &json!({ "cohorte": before() }));
        let nobody = Accounts::default();
        settings_file::migrate(&dir.0, &nobody).unwrap();
        // The switches are saved meanwhile: the table is not lost.
        let mut s = load_cohorte_settings(&dir.0);
        s.offer_cohorte_first = false;
        for _ in 0..2 {
            save_cohorte_settings(&dir.0, &s, &nobody).unwrap();
        }
        let first = Accounts {
            old: None,
            all: vec![saved("n", "new.atlassian.net")],
        };
        settings_file::migrate(&dir.0, &first).unwrap();
        let s = load_cohorte_settings(&dir.0);
        assert!(!s.offer_cohorte_first);
        assert_eq!(s.table("n").status_for(StageGroup::Done), Some("Terminé"));
        assert!(s.table("n").table_saved);
        assert!(on_disk(&dir)["cohorte"].get(UNATTACHED).is_none());
    }

    /// A page that read the settings before the table was migrated — or before another window
    /// added one — toggles a switch: it never saw that table, so it is not deleting it.
    #[test]
    fn a_save_that_does_not_know_a_table_keeps_it() {
        let dir = TempDir::new();
        put_file(&dir, &json!({ "cohorte": before() }));
        let mut stale = load_cohorte_settings(&dir.0);
        assert!(stale.tables.is_empty());
        stale.offer_cohorte_first = false;
        let saved = save_cohorte_settings(&dir.0, &stale, &who()).unwrap();
        assert!(!saved.offer_cohorte_first);
        assert_eq!(
            saved.table("a").status_for(StageGroup::Done),
            Some("Terminé")
        );
        assert!(saved.table("a").table_saved);
        assert_eq!(load_cohorte_settings(&dir.0), saved);
    }

    #[test]
    fn a_table_of_an_unknown_account_or_two_of_one_are_refused() {
        let dir = TempDir::new();
        let save = |tables: &[JiraCohorteTable]| {
            save_cohorte_settings(&dir.0, &of(tables), &who()).unwrap_err()
        };
        let e = save(&[JiraCohorteTable::unsaved("gone")]);
        assert_eq!(e.code, ErrorCode::JiraConnectionNotFound);
        assert_eq!(e.detail.unwrap()["connectionId"], "gone");
        assert_eq!(field(&save(&[empty(), empty()])), Some("tables"));
        assert!(!dir.0.join(SETTINGS_FILE).exists());
    }
}
