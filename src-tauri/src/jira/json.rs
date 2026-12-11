//! Jira's own JSON shapes (issue, search result, comment list, transitions, projects) → the
//! client types. Unknown fields are ignored; a missing **required** field is
//! `JIRA_OUTPUT_INVALID` with `detail: { field }` — a field *name*, never ticket text (FR-5).
//!
//! The shapes are pinned by the REST v3 fixtures of JI-0 (`tests/fixtures/jira/rest/`), whose
//! envelopes were written from the public docs and not re-captured (research §1), so the
//! containers are read tolerantly: a search result may be `{ issues: [...] }` or a bare array, a
//! comment list `{ comments: [...] }` or a bare array.

use super::client::{Comment, Issue, SearchPage, Status, Transition};
use super::{JiraProjectRef, StatusCategory, UserRef};
use crate::ipc::{AppError, ErrorCode};
use serde_json::{json, Map, Value};

pub fn invalid(field: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraOutputInvalid,
        "Jira returned data Francois could not read.",
        json!({ "field": field }),
    )
}

fn str_at<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = v;
    for p in path {
        cur = cur.get(p)?;
    }
    cur.as_str()
}

fn req(v: &Value, path: &[&str], name: &str) -> Result<String, AppError> {
    str_at(v, path)
        .map(str::to_string)
        .ok_or_else(|| invalid(name))
}

/// Jira timestamps: `2026-12-10T02:58:58.567+0100` (no colon in the offset), or RFC 3339.
pub fn parse_time(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f%z")
        .or_else(|_| chrono::DateTime::parse_from_rfc3339(s))
        .ok()
        .map(|d| d.timestamp_millis())
}

/// `https://<site>/rest/api/3/issue/10087` → `https://<site>/browse/<key>`.
fn browse_url(self_link: Option<&str>, key: &str) -> String {
    self_link
        .and_then(|s| url::Url::parse(s).ok())
        .and_then(|u| {
            let host = u.host_str()?.to_string();
            Some(format!("{}://{}/browse/{}", u.scheme(), host, key))
        })
        .unwrap_or_default()
}

fn status(v: &Value) -> Option<Status> {
    let name = v.get("name")?.as_str()?.to_string();
    let category = str_at(v, &["statusCategory", "key"])
        .map(StatusCategory::from_jira_key)
        .unwrap_or(StatusCategory::Todo);
    Some(Status { name, category })
}

pub(super) fn user(v: Option<&Value>) -> Option<UserRef> {
    let v = v?;
    Some(UserRef {
        account_id: v
            .get("accountId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        display_name: v.get("displayName")?.as_str()?.to_string(),
    })
}

/// The board sprint, when a custom field carries Jira Software's sprint objects
/// (`[{ id, name, state, boardId }]`): the active one, else the last listed. Field ids vary per
/// site, so the shape is recognised rather than the id.
fn sprint(fields: &Map<String, Value>) -> Option<String> {
    for (k, v) in fields {
        if !k.starts_with("customfield_") {
            continue;
        }
        let Some(arr) = v.as_array() else { continue };
        let sprints: Vec<&Value> = arr
            .iter()
            .filter(|s| s.get("boardId").is_some() && s.get("state").is_some())
            .collect();
        if sprints.is_empty() {
            continue;
        }
        let pick = sprints
            .iter()
            .find(|s| s.get("state").and_then(Value::as_str) == Some("active"))
            .or(sprints.last())?;
        return pick.get("name").and_then(Value::as_str).map(str::to_string);
    }
    None
}

/// Story points: Jira Cloud's default *Story point estimate* field (`customfield_10016`) when
/// it holds a number. Other sites' point fields read as absent (best effort, research §4).
fn points(fields: &Map<String, Value>) -> Option<f64> {
    fields.get("customfield_10016").and_then(Value::as_f64)
}

pub fn issue(v: &Value) -> Result<Issue, AppError> {
    let id = match v.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => return Err(invalid("id")),
    };
    let key = req(v, &["key"], "key")?;
    let fields = v
        .get("fields")
        .and_then(Value::as_object)
        .ok_or_else(|| invalid("fields"))?;
    let fv = v.get("fields").unwrap_or(&Value::Null);
    let summary = req(fv, &["summary"], "fields.summary")?;
    let type_name = req(fv, &["issuetype", "name"], "fields.issuetype.name")?;
    let status = fields
        .get("status")
        .and_then(status)
        .ok_or_else(|| invalid("fields.status.name"))?;
    let project_key = str_at(fv, &["project", "key"])
        .map(str::to_string)
        .unwrap_or_else(|| super::project_of(&key).to_string());
    Ok(Issue {
        url: browse_url(str_at(v, &["self"]), &key),
        id,
        summary,
        type_name,
        status,
        priority: str_at(fv, &["priority", "name"]).map(str::to_string),
        project_key,
        reporter: user(fields.get("reporter")),
        created_at: str_at(fv, &["created"]).and_then(parse_time),
        description: fields.get("description").cloned().unwrap_or(Value::Null),
        sprint: sprint(fields),
        points: points(fields),
        fields: fields.clone(),
        key,
    })
}

pub fn search_page(v: &Value) -> Result<SearchPage, AppError> {
    let (list, total, is_last) = match v {
        Value::Array(a) => (a, None, None),
        Value::Object(o) => (
            o.get("issues")
                .and_then(Value::as_array)
                .ok_or_else(|| invalid("issues"))?,
            o.get("total").and_then(Value::as_u64).map(|t| t as u32),
            o.get("isLast").and_then(Value::as_bool),
        ),
        _ => return Err(invalid("issues")),
    };
    let issues = list.iter().map(issue).collect::<Result<Vec<_>, _>>()?;
    Ok(SearchPage {
        issues,
        total,
        is_last,
    })
}

pub fn comments(v: &Value) -> Result<Vec<Comment>, AppError> {
    let list = match v {
        Value::Array(a) => a,
        Value::Object(o) => o
            .get("comments")
            .and_then(Value::as_array)
            .ok_or_else(|| invalid("comments"))?,
        _ => return Err(invalid("comments")),
    };
    list.iter()
        .map(|c| {
            Ok(Comment {
                id: match c.get("id") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    _ => return Err(invalid("comments[].id")),
                },
                author: str_at(c, &["author", "displayName"])
                    .unwrap_or("Unknown")
                    .to_string(),
                author_id: str_at(c, &["author", "accountId"])
                    .filter(|a| !a.is_empty())
                    .map(str::to_string),
                created_at: str_at(c, &["created"])
                    .and_then(parse_time)
                    .ok_or_else(|| invalid("comments[].created"))?,
                body: c.get("body").cloned().unwrap_or(Value::Null),
            })
        })
        .collect()
}

pub fn transitions(v: &Value) -> Result<Vec<Transition>, AppError> {
    let list = v
        .get("transitions")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("transitions"))?;
    list.iter()
        .map(|t| {
            Ok(Transition {
                id: req(t, &["id"], "transitions[].id")?,
                name: req(t, &["name"], "transitions[].name")?,
                to: t
                    .get("to")
                    .and_then(status)
                    .ok_or_else(|| invalid("transitions[].to.name"))?,
            })
        })
        .collect()
}

pub fn projects(v: &Value) -> Result<Vec<JiraProjectRef>, AppError> {
    let list = match v {
        Value::Array(a) => a,
        Value::Object(o) => o
            .get("values")
            .or_else(|| o.get("projects"))
            .and_then(Value::as_array)
            .ok_or_else(|| invalid("projects"))?,
        _ => return Err(invalid("projects")),
    };
    list.iter()
        .map(|p| {
            Ok(JiraProjectRef {
                key: req(p, &["key"], "projects[].key")?,
                name: req(p, &["name"], "projects[].name")?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/jira/rest")
            .join(name);
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn parses_the_fran_27_issue_fixture() {
        let i = issue(&fixture("issue_FRAN-27.json")).unwrap();
        assert_eq!(i.id, "10087");
        assert_eq!(i.key, "FRAN-27");
        assert_eq!(
            i.url,
            "https://thebidouilleagency.atlassian.net/browse/FRAN-27"
        );
        assert_eq!(i.type_name, "Tâche");
        assert_eq!(i.status.name, "À faire");
        assert_eq!(i.status.category, StatusCategory::Todo);
        assert_eq!(i.priority.as_deref(), Some("Medium"));
        assert_eq!(i.project_key, "FRAN");
        assert_eq!(i.reporter.as_ref().unwrap().display_name, "Reporter One");
        assert!(i.created_at.is_some());
        assert_eq!(i.description["type"], "doc");
        assert_eq!(i.sprint, None);
        assert_eq!(i.points, None);
    }

    #[test]
    fn parses_the_search_fixtures() {
        let p = search_page(&fixture("search_jql.json")).unwrap();
        assert_eq!(p.issues.len(), 5);
        assert!(p.issues.iter().all(|i| i.project_key == "FRAN"));
        let empty = search_page(&fixture("search_jql_empty.json")).unwrap();
        assert!(empty.issues.is_empty());
        assert_eq!(empty.is_last, Some(true));
    }

    #[test]
    fn a_bare_array_is_a_search_result_too() {
        let i = fixture("issue_FRAN-27.json");
        let p = search_page(&Value::Array(vec![i])).unwrap();
        assert_eq!(p.issues.len(), 1);
        assert_eq!(p.total, None);
    }

    #[test]
    fn parses_comments_and_transitions_fixtures() {
        let c = comments(&fixture("comments_one.json")).unwrap();
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].author, "Commenter Two");
        assert_eq!(
            c[0].author_id.as_deref(),
            Some("557058:00000000-0000-0000-0000-000000000002")
        );
        assert_eq!(c[0].body["type"], "doc");
        assert!(comments(&fixture("comments_FRAN-27.json"))
            .unwrap()
            .is_empty());

        let t = transitions(&fixture("transitions_FRAN-27.json")).unwrap();
        let names: Vec<&str> = t.iter().map(|t| t.to.name.as_str()).collect();
        assert!(names.contains(&"En cours"));
        assert!(names.contains(&"Terminé"));
        let done = t.iter().find(|t| t.to.name == "Terminé").unwrap();
        assert_eq!(done.to.category, StatusCategory::Done);
    }

    #[test]
    fn a_missing_required_field_is_output_invalid_naming_the_field_only() {
        let mut v = fixture("issue_FRAN-27.json");
        v["fields"].as_object_mut().unwrap().remove("summary");
        let e = issue(&v).unwrap_err();
        assert_eq!(e.code, ErrorCode::JiraOutputInvalid);
        assert_eq!(e.detail.unwrap()["field"], "fields.summary");
        assert!(!e.message.contains("Spike"));

        let mut v = fixture("issue_FRAN-27.json");
        v.as_object_mut().unwrap().remove("key");
        assert_eq!(issue(&v).unwrap_err().code, ErrorCode::JiraOutputInvalid);
        assert_eq!(
            search_page(&json!({ "nope": 1 })).unwrap_err().code,
            ErrorCode::JiraOutputInvalid
        );
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let mut v = fixture("issue_FRAN-27.json");
        v["somethingNew"] = json!({ "x": 1 });
        assert!(issue(&v).is_ok());
    }

    #[test]
    fn sprint_and_points_are_read_when_present() {
        let mut v = fixture("issue_FRAN-27.json");
        v["fields"]["customfield_10020"] = json!([
            { "id": 1, "name": "Sprint 11", "state": "closed", "boardId": 3 },
            { "id": 2, "name": "Sprint 12", "state": "active", "boardId": 3 }
        ]);
        v["fields"]["customfield_10016"] = json!(3.0);
        let i = issue(&v).unwrap();
        assert_eq!(i.sprint.as_deref(), Some("Sprint 12"));
        assert_eq!(i.points, Some(3.0));
    }

    #[test]
    fn times_parse_with_and_without_a_colon_offset() {
        assert_eq!(
            parse_time("2026-12-10T02:58:58.567+0100"),
            parse_time("2026-12-10T01:58:58.567Z")
        );
        assert!(parse_time("yesterday").is_none());
    }

    #[test]
    fn projects_accept_a_bare_array_or_values() {
        let a = json!([{ "key": "ORB", "name": "Orbit" }]);
        let b = json!({ "values": [{ "key": "ORB", "name": "Orbit" }] });
        assert_eq!(projects(&a).unwrap(), projects(&b).unwrap());
    }
}
