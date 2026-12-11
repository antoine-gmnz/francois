//! FR-13: acceptance criteria, extracted — never guessed from free text.
//!
//! *section* (the default, epic decision 4): the first heading — or a line that is entirely
//! bold — whose text equals the configured heading case-insensitively, ignoring a trailing `:`;
//! then every list item (ordered or not, one level) until the next heading. A leading `[ ]` /
//! `[x]` is a checkbox, not text: that is how FRAN tickets write their criteria (research §4).
//! *field*: a custom field — a string split into lines, a list taken as-is.

use super::adf::{self, Block};
use super::client::Issue;
use super::CriteriaSource;
use serde_json::Value;

/// FR-13: each item is at most 500 characters.
pub const ITEM_MAX: usize = 500;

fn norm(s: &str) -> String {
    s.trim().trim_end_matches(':').trim().to_lowercase()
}

fn clean(s: &str) -> Option<String> {
    let (text, _) = adf::split_checkbox(s);
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(ITEM_MAX).collect())
}

/// Index of the block that opens the criteria section, if any.
fn section_start(blocks: &[Block], heading: &str) -> Option<usize> {
    let want = norm(heading);
    if want.is_empty() {
        return None;
    }
    blocks
        .iter()
        .position(|b| b.heading_text().is_some_and(|t| norm(t) == want))
}

/// The section's extent: `[start, end)` where `end` is the next heading (or the end).
fn section_range(blocks: &[Block], heading: &str) -> Option<(usize, usize)> {
    let start = section_start(blocks, heading)?;
    let end = blocks[start + 1..]
        .iter()
        .position(|b| b.heading_text().is_some())
        .map(|i| start + 1 + i)
        .unwrap_or(blocks.len());
    Some((start, end))
}

fn from_blocks(blocks: &[Block]) -> Vec<String> {
    let mut out = Vec::new();
    for b in blocks {
        if let Block::List { items, .. } = b {
            out.extend(items.iter().filter_map(|i| clean(&i.text)));
        }
    }
    out
}

fn from_field(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => s
            .lines()
            .filter_map(|l| {
                let l = l.trim_start();
                let l = ["- ", "* ", "+ ", "• "]
                    .iter()
                    .find_map(|p| l.strip_prefix(p))
                    .unwrap_or(l);
                clean(l)
            })
            .collect(),
        Value::Array(items) => items
            .iter()
            .filter_map(|i| match i {
                Value::String(s) => clean(s),
                Value::Object(o) => o
                    .get("value")
                    .or_else(|| o.get("name"))
                    .and_then(Value::as_str)
                    .and_then(clean),
                _ => None,
            })
            .collect(),
        // A rich-text custom field (ADF): its list items, else its lines.
        Value::Object(_) => {
            let blocks = adf::blocks(v);
            let items = from_blocks(&blocks);
            if items.is_empty() {
                from_field(&Value::String(adf::render(&blocks)))
            } else {
                items
            }
        }
        _ => Vec::new(),
    }
}

pub fn extract_criteria(issue: &Issue, source: &CriteriaSource) -> Vec<String> {
    match source {
        CriteriaSource::Section { heading } => {
            let blocks = adf::blocks(&issue.description);
            match section_range(&blocks, heading) {
                Some((start, end)) => from_blocks(&blocks[start + 1..end]),
                None => Vec::new(),
            }
        }
        CriteriaSource::Field { field_id } => issue
            .fields
            .get(field_id)
            .map(from_field)
            .unwrap_or_default(),
    }
}

/// FR-14: the description with the criteria section removed (the brief lists the criteria on
/// their own). A field source leaves the description whole.
pub fn description_without_criteria(issue: &Issue, source: &CriteriaSource) -> String {
    let mut blocks = adf::blocks(&issue.description);
    if let CriteriaSource::Section { heading } = source {
        if let Some((start, end)) = section_range(&blocks, heading) {
            blocks.drain(start..end);
        }
    }
    adf::render(&blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jira::client::Status;
    use crate::jira::StatusCategory;
    use serde_json::{json, Map};

    pub fn issue_with(description: Value, fields: Map<String, Value>) -> Issue {
        Issue {
            id: "1".into(),
            key: "ORB-412".into(),
            url: String::new(),
            summary: "s".into(),
            type_name: "Bug".into(),
            status: Status {
                name: "To Do".into(),
                category: StatusCategory::Todo,
            },
            priority: None,
            project_key: "ORB".into(),
            reporter: None,
            created_at: None,
            description,
            sprint: None,
            points: None,
            fields,
        }
    }

    fn section(h: &str) -> CriteriaSource {
        CriteriaSource::Section { heading: h.into() }
    }

    const MD: &str = "Context.\n\n## Acceptance criteria:\n- [ ] the state survives the callback\n- [x] a retry reuses it\n-   \n1. errors are typed\n\n## Notes\n- not a criterion";

    #[test]
    fn section_items_until_the_next_heading() {
        let i = issue_with(json!(MD), Map::new());
        assert_eq!(
            extract_criteria(&i, &section("acceptance CRITERIA")),
            vec![
                "the state survives the callback",
                "a retry reuses it",
                "errors are typed"
            ]
        );
    }

    #[test]
    fn no_heading_means_no_criteria_never_a_guess() {
        let i = issue_with(
            json!("- looks like a criterion\n- but no heading"),
            Map::new(),
        );
        assert!(extract_criteria(&i, &section("Acceptance criteria")).is_empty());
        let i = issue_with(Value::Null, Map::new());
        assert!(extract_criteria(&i, &section("Acceptance criteria")).is_empty());
    }

    #[test]
    fn the_fran_27_fixture_yields_its_french_criteria_under_its_heading() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/jira/rest/issue_FRAN-27.json");
        let v: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let issue = crate::jira::json::issue(&v).unwrap();
        let got = extract_criteria(&issue, &section("Critères d'acceptation"));
        assert!(!got.is_empty());
        assert!(got.iter().all(|c| !c.starts_with('[')), "{got:?}");
        // The default heading is English; FRAN's is French — no match, so no criteria.
        assert!(extract_criteria(&issue, &CriteriaSource::default()).is_empty());
    }

    #[test]
    fn a_bold_line_opens_the_section_too() {
        let i = issue_with(
            json!("**Acceptance criteria**\n- one\n**Out of scope**\n- two"),
            Map::new(),
        );
        assert_eq!(
            extract_criteria(&i, &section("Acceptance criteria")),
            vec!["one"]
        );
    }

    #[test]
    fn items_are_capped_at_500_chars_and_nested_items_ignored() {
        let long = "x".repeat(800);
        let doc = json!({ "type": "doc", "content": [
            { "type": "heading", "attrs": { "level": 3 }, "content": [{ "type": "text", "text": "Acceptance criteria" }] },
            { "type": "bulletList", "content": [
                { "type": "listItem", "content": [
                    { "type": "paragraph", "content": [{ "type": "text", "text": long }] },
                    { "type": "bulletList", "content": [{ "type": "listItem", "content": [
                        { "type": "paragraph", "content": [{ "type": "text", "text": "nested" }] }
                    ]}]}
                ]}
            ]}
        ]});
        let got = extract_criteria(
            &issue_with(doc, Map::new()),
            &section("Acceptance criteria"),
        );
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].chars().count(), ITEM_MAX);
    }

    #[test]
    fn a_field_source_reads_strings_lists_and_adf() {
        let mut f = Map::new();
        f.insert("customfield_1".into(), json!("- a\n\n[ ] b\n"));
        f.insert("customfield_2".into(), json!(["c", { "value": "d" }, ""]));
        f.insert(
            "customfield_3".into(),
            json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "e" }] }] }),
        );
        let i = issue_with(json!(MD), f);
        let field = |id: &str| CriteriaSource::Field {
            field_id: id.into(),
        };
        assert_eq!(
            extract_criteria(&i, &field("customfield_1")),
            vec!["a", "b"]
        );
        assert_eq!(
            extract_criteria(&i, &field("customfield_2")),
            vec!["c", "d"]
        );
        assert_eq!(extract_criteria(&i, &field("customfield_3")), vec!["e"]);
        assert!(extract_criteria(&i, &field("customfield_9")).is_empty());
    }

    #[test]
    fn the_description_loses_only_the_criteria_section() {
        let i = issue_with(json!(MD), Map::new());
        let d = description_without_criteria(&i, &section("Acceptance criteria"));
        assert!(d.contains("Context."));
        assert!(d.contains("## Notes"));
        assert!(!d.contains("survives"));
        let whole = description_without_criteria(
            &i,
            &CriteriaSource::Field {
                field_id: "customfield_1".into(),
            },
        );
        assert!(whole.contains("survives"));
    }
}
