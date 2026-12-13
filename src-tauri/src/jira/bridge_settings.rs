//! jira-cohorte-bridge §4.5 (JI-12, FRAN-39): Settings › Jira › **With cohorte** on the core side.
//!
//! The model is `contract/jira-cohorte-bridge.ts` `JiraCohorteSettings`, stored under the
//! `cohorte` key of `jira.json` (decision 2026-08-17) and read/written only by
//! `jira_cohorte_settings` / `jira_save_cohorte_settings`. `jira_save_settings` keeps the key it
//! does not model (`settings_file::save_settings`), and both saves share one file lock.
//!
//! **Accessors for the next layers** — JI-10 (the mirror) and JI-11 (checkpoints, CP4) call these
//! on a settings value read from disk at the moment they need it (`commands::cohorte_settings`),
//! never a cached copy. That is how *a change of the table applies to the next stage change,
//! without rewriting the past*: a save writes `jira.json` › `cohorte` and nothing else — no Jira
//! call, no mirror memory, no event.
//!  * [`JiraCohorteSettings::bridge_enabled`] — FR-22 (FR-1's switch)
//!  * [`JiraCohorteSettings::status_for`] — FR-12/FR-14: the saved Jira status for a group
//!  * [`JiraCohorteSettings::posts`] — FR-15: the group's *also posts*
//!  * [`JiraCohorteSettings::todo_counts_as_validated`] — FR-23 / FR-9 step 2
//!  * [`JiraCohorteSettings::offer_cohorte_first`] — FR-23 / FR-7
//!  * [`JiraCohorteSettings::cp4_from_jira`] — FR-23 / FR-20
//!  * [`JiraCohorteSettings::posts_cp1_plan`] — FR-23 (= `posts(Working)`)

use super::SETTINGS_FILE;
use crate::ipc::{AppError, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::json;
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
    Acceptance,
    Done,
    Rejected,
}

impl StageGroup {
    pub const ALL: [StageGroup; 7] = [
        StageGroup::Intake,
        StageGroup::Backlog,
        StageGroup::Working,
        StageGroup::Review,
        StageGroup::Acceptance,
        StageGroup::Done,
        StageGroup::Rejected,
    ];

    /// FR-12 *also posts*: working (the CP1 plan, off), review (the PR link), acceptance (the
    /// note), rejected (the reason). The others post nothing.
    pub fn default_post(self) -> Option<bool> {
        match self {
            StageGroup::Working => Some(false),
            StageGroup::Review | StageGroup::Acceptance | StageGroup::Rejected => Some(true),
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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraCohorteSettings {
    pub enabled: bool,
    pub stages: Vec<StageMapping>,
    pub todo_counts_as_validated: bool,
    pub offer_cohorte_first: bool,
    pub cp4_from_jira: bool,
    /// Additive (JI-12): the table has been saved at least once. Until then Settings preselects
    /// it from the workflow's names (FR-12) — so a table the user deliberately set to *not
    /// mirrored* everywhere is never re-preselected. Once true, a save cannot clear it.
    pub table_saved: bool,
}

impl Default for JiraCohorteSettings {
    fn default() -> Self {
        JiraCohorteSettings {
            enabled: true,
            stages: StageGroup::ALL
                .iter()
                .map(|g| StageMapping {
                    group: *g,
                    status: None,
                    post: g.default_post(),
                })
                .collect(),
            todo_counts_as_validated: true,
            offer_cohorte_first: true,
            cp4_from_jira: true,
            table_saved: false,
        }
    }
}

// ---------- accessors (one per concern, for JI-10 / JI-11) ----------

impl JiraCohorteSettings {
    fn row(&self, group: StageGroup) -> Option<&StageMapping> {
        self.stages.iter().find(|m| m.group == group)
    }

    /// FR-22: the bridge switch. Off ⇒ FR-1 is false everywhere.
    pub fn bridge_enabled(&self) -> bool {
        self.enabled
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

    /// FR-23 / FR-9 step 2: a Jira ticket in To Do counts as validated (skip CP0).
    pub fn todo_counts_as_validated(&self) -> bool {
        self.todo_counts_as_validated
    }

    /// FR-23 / FR-7: *Through cohorte* is the picker's default.
    pub fn offer_cohorte_first(&self) -> bool {
        self.offer_cohorte_first
    }

    /// FR-23 / FR-20: a Done / Reopened move in Jira becomes a CP4 proposal.
    pub fn cp4_from_jira(&self) -> bool {
        self.cp4_from_jira
    }

    /// FR-23: *Post the CP1 plan on the ticket* — the working group's *also posts*.
    pub fn posts_cp1_plan(&self) -> bool {
        self.posts(StageGroup::Working)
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

impl JiraCohorteSettings {
    /// What any reader sees, whatever the file held: exactly seven rows in FR-12 order, blank or
    /// unusable statuses ⇒ not mirrored, `post` only on the four groups that have one. The first
    /// row of a group wins; a missing group is its default row.
    pub fn normalised(mut self) -> JiraCohorteSettings {
        self.stages = StageGroup::ALL
            .iter()
            .map(|g| match self.stages.iter().find(|m| m.group == *g) {
                Some(m) => canonical_row(*g, clean_status(&m.status).unwrap_or(None), m.post),
                None => canonical_row(*g, None, None),
            })
            .collect();
        self
    }
}

/// `jira_save_cohorte_settings` (FR-21–FR-23): exactly one row per group, any order; a status
/// name trimmed (blank ⇒ not mirrored) and refused when it cannot be a status name. The same
/// status on several groups is valid. `post` on a group without one is dropped. `tableSaved`
/// only ever goes false → true (`previous` is what is on disk).
pub fn validate(
    input: &JiraCohorteSettings,
    previous: &JiraCohorteSettings,
) -> Result<JiraCohorteSettings, AppError> {
    let mut stages = Vec::with_capacity(StageGroup::ALL.len());
    for g in StageGroup::ALL {
        let mut rows = input.stages.iter().filter(|m| m.group == g);
        let (Some(row), None) = (rows.next(), rows.next()) else {
            return Err(invalid(
                "stages",
                "The table needs exactly one row per stage.",
            ));
        };
        let status = clean_status(&row.status)
            .map_err(|()| invalid("stages", "That is not a Jira status name."))?;
        stages.push(canonical_row(g, status, row.post));
    }
    Ok(JiraCohorteSettings {
        enabled: input.enabled,
        stages,
        todo_counts_as_validated: input.todo_counts_as_validated,
        offer_cohorte_first: input.offer_cohorte_first,
        cp4_from_jira: input.cp4_from_jira,
        table_saved: input.table_saved || previous.table_saved,
    })
}

// ---------- jira.json › cohorte ----------

fn read_object(dir: &Path) -> Option<serde_json::Map<String, serde_json::Value>> {
    let raw = std::fs::read(dir.join(SETTINGS_FILE)).ok()?;
    match serde_json::from_slice(&raw).ok()? {
        serde_json::Value::Object(m) => Some(m),
        _ => None,
    }
}

/// `jira.json` › `cohorte` — missing file, missing key or a key that does not parse ⇒ defaults
/// (the bridge is then on, per FR-22's default). Never fails: an unreadable bridge setting must
/// not take `jira-tickets` down with it. Always [`JiraCohorteSettings::normalised`].
pub fn load_cohorte_settings(dir: &Path) -> JiraCohorteSettings {
    read_object(dir)
        .and_then(|mut m| m.remove("cohorte"))
        .and_then(|v| serde_json::from_value::<JiraCohorteSettings>(v).ok())
        .unwrap_or_default()
        .normalised()
}

/// Validates against what is on disk and writes **only** `jira.json` › `cohorte`, atomically,
/// through `settings_file.rs` (the one writer of `jira.json`, under the lock `jira_save_settings`
/// also takes); every other key is kept as it is. A `jira.json` that exists but is not a JSON
/// object is refused rather than overwritten.
pub fn save_cohorte_settings(
    dir: &Path,
    input: &JiraCohorteSettings,
) -> Result<JiraCohorteSettings, AppError> {
    let mut saved = None;
    super::settings_file::update_key(dir, "cohorte", |old| {
        let previous = old
            .and_then(|v| serde_json::from_value::<JiraCohorteSettings>(v).ok())
            .unwrap_or_default();
        let clean = validate(input, &previous)?;
        let value = serde_json::to_value(&clean)
            .map_err(|_| AppError::new(ErrorCode::Internal, "Could not encode the settings."))?;
        saved = Some(clean);
        Ok(value)
    })?;
    saved.ok_or_else(|| AppError::new(ErrorCode::Internal, "Could not save the settings."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::JiraSettings;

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

    fn with_status(mut s: JiraCohorteSettings, g: StageGroup, status: &str) -> JiraCohorteSettings {
        s.stages.iter_mut().find(|m| m.group == g).unwrap().status = Some(status.into());
        s
    }

    fn field(e: &AppError) -> Option<&str> {
        e.detail.as_ref()?.get("field")?.as_str()
    }

    #[test]
    fn settings_default_on_and_read_tolerantly() {
        let d = JiraCohorteSettings::default();
        assert!(
            d.enabled && d.todo_counts_as_validated && d.offer_cohorte_first && d.cp4_from_jira
        );
        assert!(!d.table_saved);
        assert_eq!(d.stages.len(), 7);
        assert!(d.stages.iter().all(|m| m.status.is_none()));
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(
            v["stages"][2],
            json!({"group": "working", "status": null, "post": false})
        );
        assert_eq!(v["stages"][0], json!({"group": "intake", "status": null}));
        assert_eq!(v["todoCountsAsValidated"], json!(true));
        assert_eq!(v["tableSaved"], json!(false));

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
    fn a_hand_edited_table_reads_as_seven_canonical_rows() {
        let dir = TempDir::new();
        std::fs::write(
            dir.0.join(SETTINGS_FILE),
            r#"{"cohorte":{"stages":[
                {"group":"done","status":"  Terminé "},
                {"group":"backlog","status":"   ","post":true},
                {"group":"done","status":"second wins nothing"},
                {"group":"review","status":"In Review"}
            ]}}"#,
        )
        .unwrap();
        let s = load_cohorte_settings(&dir.0);
        let groups: Vec<StageGroup> = s.stages.iter().map(|m| m.group).collect();
        assert_eq!(groups, StageGroup::ALL.to_vec());
        assert_eq!(s.status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(s.status_for(StageGroup::Backlog), None);
        assert_eq!(s.stages[1].post, None, "backlog has no also-posts");
        assert_eq!(s.status_for(StageGroup::Review), Some("In Review"));
        assert!(s.posts(StageGroup::Review), "a missing post is the default");
        assert_eq!(s.status_for(StageGroup::Working), None);
    }

    #[test]
    fn accessors_answer_one_concern_each() {
        let mut s = with_status(
            JiraCohorteSettings::default(),
            StageGroup::Backlog,
            "À faire",
        );
        assert_eq!(s.status_for(StageGroup::Backlog), Some("À faire"));
        assert_eq!(s.status_for(StageGroup::Intake), None);
        assert!(!s.posts_cp1_plan(), "Post the CP1 plan is off by default");
        assert!(s.posts(StageGroup::Acceptance) && s.posts(StageGroup::Rejected));
        assert!(!s.posts(StageGroup::Done) && !s.posts(StageGroup::Intake));
        s.stages[2].post = Some(true);
        assert!(s.posts_cp1_plan());
        // A stray post on a group without one is never honoured.
        s.stages[5].post = Some(true);
        assert!(!s.posts(StageGroup::Done));
        s.enabled = false;
        s.todo_counts_as_validated = false;
        s.offer_cohorte_first = false;
        s.cp4_from_jira = false;
        assert!(!s.bridge_enabled());
        assert!(!s.todo_counts_as_validated() && !s.offer_cohorte_first() && !s.cp4_from_jira());
    }

    #[test]
    fn many_stages_may_map_to_one_status() {
        let mut s = JiraCohorteSettings::default();
        for g in [
            StageGroup::Working,
            StageGroup::Review,
            StageGroup::Acceptance,
        ] {
            s = with_status(s, g, "En cours");
        }
        let clean = validate(&s, &JiraCohorteSettings::default()).unwrap();
        assert_eq!(clean.status_for(StageGroup::Working), Some("En cours"));
        assert_eq!(clean.status_for(StageGroup::Review), Some("En cours"));
        assert_eq!(clean.status_for(StageGroup::Acceptance), Some("En cours"));
    }

    #[test]
    fn the_table_needs_exactly_one_row_per_group() {
        let base = JiraCohorteSettings::default();
        let mut missing = base.clone();
        missing.stages.pop();
        assert_eq!(
            field(&validate(&missing, &base).unwrap_err()),
            Some("stages")
        );
        let mut dup = base.clone();
        dup.stages.push(dup.stages[0].clone());
        assert_eq!(field(&validate(&dup, &base).unwrap_err()), Some("stages"));
        // Any order is accepted and saved in FR-12 order.
        let mut shuffled = base.clone();
        shuffled.stages.reverse();
        assert_eq!(validate(&shuffled, &base).unwrap().stages, base.stages);
    }

    #[test]
    fn statuses_are_trimmed_and_checked() {
        let base = JiraCohorteSettings::default();
        let s = with_status(base.clone(), StageGroup::Done, "  Done ");
        assert_eq!(
            validate(&s, &base).unwrap().status_for(StageGroup::Done),
            Some("Done")
        );
        let blank = with_status(base.clone(), StageGroup::Done, "  ");
        assert_eq!(
            validate(&blank, &base)
                .unwrap()
                .status_for(StageGroup::Done),
            None
        );
        let ctl = with_status(base.clone(), StageGroup::Done, "Do\nne");
        assert_eq!(field(&validate(&ctl, &base).unwrap_err()), Some("stages"));
        let long = with_status(base.clone(), StageGroup::Done, &"x".repeat(256));
        assert_eq!(field(&validate(&long, &base).unwrap_err()), Some("stages"));
    }

    #[test]
    fn post_is_kept_only_where_the_group_has_one() {
        let base = JiraCohorteSettings::default();
        let mut s = base.clone();
        s.stages[1].post = Some(true); // backlog
        s.stages[2].post = None; // working: default (off)
        s.stages[3].post = Some(false); // review switched off
        let clean = validate(&s, &base).unwrap();
        assert_eq!(clean.stages[1].post, None);
        assert_eq!(clean.stages[2].post, Some(false));
        assert_eq!(clean.stages[3].post, Some(false));
    }

    #[test]
    fn table_saved_only_ever_turns_on() {
        let on = JiraCohorteSettings {
            table_saved: true,
            ..Default::default()
        };
        let off = JiraCohorteSettings::default();
        assert!(validate(&off, &on).unwrap().table_saved);
        assert!(validate(&on, &off).unwrap().table_saved);
        assert!(!validate(&off, &off).unwrap().table_saved);
    }

    #[test]
    fn saving_writes_only_the_cohorte_key_and_touches_nothing_else() {
        let dir = TempDir::new();
        let jira = r#"{"enabled":true,"jql":"project = X","mappings":[]}"#;
        std::fs::write(dir.0.join(SETTINGS_FILE), jira).unwrap();
        // The mirror memory is the past: a table change must not rewrite it.
        let memory = br#"{"10001":{"lastGroup":"working","lastMirroredStatus":"In Progress"}}"#;
        std::fs::write(dir.0.join("jira-bridge.json"), memory).unwrap();

        let s = with_status(
            JiraCohorteSettings::default(),
            StageGroup::Working,
            "En cours",
        );
        let saved = save_cohorte_settings(&dir.0, &s).unwrap();
        assert_eq!(saved.status_for(StageGroup::Working), Some("En cours"));

        let doc: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.0.join(SETTINGS_FILE)).unwrap()).unwrap();
        assert_eq!(doc["jql"], json!("project = X"));
        assert_eq!(doc["enabled"], json!(true));
        assert_eq!(doc["cohorte"]["stages"][2]["status"], json!("En cours"));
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
        let e = save_cohorte_settings(&dir.0, &JiraCohorteSettings::default()).unwrap_err();
        assert_eq!(e.code, ErrorCode::Internal);
        assert_eq!(
            std::fs::read(dir.0.join(SETTINGS_FILE)).unwrap(),
            b"not json"
        );

        let fresh = TempDir::new();
        save_cohorte_settings(&fresh.0, &JiraCohorteSettings::default()).unwrap();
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
        let bridge = with_status(JiraCohorteSettings::default(), StageGroup::Done, "Terminé");

        // cohorte, then jira-tickets
        save_cohorte_settings(&dir.0, &bridge).unwrap();
        super::super::settings_file::save_settings(&dir.0, &jira, &Default::default()).unwrap();
        assert_eq!(
            load_cohorte_settings(&dir.0).status_for(StageGroup::Done),
            Some("Terminé")
        );
        assert_eq!(
            crate::jira::load_settings(&dir.0).unwrap().jql,
            "project = ORB"
        );

        // jira-tickets, then cohorte
        jira.jql = "project = DOC".into();
        super::super::settings_file::save_settings(&dir.0, &jira, &Default::default()).unwrap();
        let bridge = with_status(bridge, StageGroup::Backlog, "À faire");
        save_cohorte_settings(&dir.0, &bridge).unwrap();
        let read = load_cohorte_settings(&dir.0);
        assert_eq!(read.status_for(StageGroup::Done), Some("Terminé"));
        assert_eq!(read.status_for(StageGroup::Backlog), Some("À faire"));
        assert_eq!(
            crate::jira::load_settings(&dir.0).unwrap().jql,
            "project = DOC"
        );
    }
}
