//! A Jira rich-text value — an ADF document (REST v3, research §3) or plain/markdown text — read
//! into a flat list of [`Block`]s, and rendered back to plain text. Criteria extraction (FR-13)
//! and the brief (FR-14) both work on the blocks, so "the criteria section" means the same thing
//! to both.

use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    Heading {
        level: u8,
        text: String,
    },
    /// `bold`: every text run is strong — FR-13 accepts such a line as a heading.
    Para {
        text: String,
        bold: bool,
    },
    List {
        ordered: bool,
        items: Vec<Item>,
    },
    Code(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub text: String,
    /// `Some` for a checklist item (ADF `taskItem`, or a leading `[ ]` / `[x]` in the text).
    pub checked: Option<bool>,
    /// A nested list, rendered indented; FR-13 reads one level only and ignores it.
    pub nested: Vec<Block>,
}

impl Block {
    /// The heading text when this block opens a section (a heading, or an all-bold line).
    pub fn heading_text(&self) -> Option<&str> {
        match self {
            Block::Heading { text, .. } => Some(text),
            Block::Para { text, bold: true } => Some(text),
            _ => None,
        }
    }
}

pub fn blocks(v: &Value) -> Vec<Block> {
    match v {
        Value::String(s) => plain_blocks(s),
        Value::Object(_) => {
            let mut out = Vec::new();
            adf_children(v, &mut out);
            out
        }
        _ => Vec::new(),
    }
}

pub fn to_text(v: &Value) -> String {
    render(&blocks(v))
}

// ---------- ADF ----------

fn content(v: &Value) -> &[Value] {
    v.get("content")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn node_type(v: &Value) -> &str {
    v.get("type").and_then(Value::as_str).unwrap_or("")
}

/// Inline text of a node, plus whether every text run was strong.
fn inline(v: &Value) -> (String, bool) {
    let mut out = String::new();
    let mut all_bold = true;
    let mut any_text = false;
    inline_into(v, &mut out, &mut all_bold, &mut any_text);
    (out.trim().to_string(), any_text && all_bold)
}

fn inline_into(v: &Value, out: &mut String, all_bold: &mut bool, any_text: &mut bool) {
    for n in content(v) {
        match node_type(n) {
            "text" => {
                let t = n.get("text").and_then(Value::as_str).unwrap_or("");
                let marks: Vec<&str> = n
                    .get("marks")
                    .and_then(Value::as_array)
                    .map(|m| m.iter().filter_map(|m| m.get("type")?.as_str()).collect())
                    .unwrap_or_default();
                if !t.trim().is_empty() {
                    *any_text = true;
                    if !marks.contains(&"strong") {
                        *all_bold = false;
                    }
                }
                if marks.contains(&"code") {
                    out.push('`');
                    out.push_str(t);
                    out.push('`');
                } else {
                    out.push_str(t);
                }
            }
            "hardBreak" => out.push('\n'),
            "mention" | "emoji" | "status" | "date" => {
                let attrs = n.get("attrs");
                let t = attrs
                    .and_then(|a| a.get("text").or_else(|| a.get("shortName")))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                out.push_str(t);
                *all_bold = false;
            }
            "inlineCard" => {
                if let Some(u) = n
                    .get("attrs")
                    .and_then(|a| a.get("url"))
                    .and_then(Value::as_str)
                {
                    out.push_str(u);
                }
                *all_bold = false;
            }
            _ => inline_into(n, out, all_bold, any_text),
        }
    }
}

fn adf_children(v: &Value, out: &mut Vec<Block>) {
    for n in content(v) {
        adf_block(n, out);
    }
}

fn adf_block(n: &Value, out: &mut Vec<Block>) {
    match node_type(n) {
        "heading" => {
            let level = n
                .get("attrs")
                .and_then(|a| a.get("level"))
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .clamp(1, 6) as u8;
            let (text, _) = inline(n);
            out.push(Block::Heading { level, text });
        }
        "paragraph" => {
            let (text, bold) = inline(n);
            if !text.is_empty() {
                out.push(Block::Para { text, bold });
            }
        }
        "bulletList" | "orderedList" | "taskList" => out.push(Block::List {
            ordered: node_type(n) == "orderedList",
            items: content(n).iter().map(adf_item).collect(),
        }),
        "codeBlock" => {
            let (text, _) = inline(n);
            out.push(Block::Code(text));
        }
        "table" => {
            for row in content(n) {
                let cells: Vec<String> = content(row).iter().map(|c| inline(c).0).collect();
                out.push(Block::Para {
                    text: cells.join(" | "),
                    bold: false,
                });
            }
        }
        "rule" | "mediaSingle" | "mediaGroup" | "media" => {}
        // blockquote, panel, expand, nestedExpand, layoutSection/Column, …: their children.
        _ => adf_children(n, out),
    }
}

fn adf_item(n: &Value) -> Item {
    let task = node_type(n) == "taskItem";
    let mut text = String::new();
    let mut nested = Vec::new();
    if task {
        text = inline(n).0;
    } else {
        for c in content(n) {
            match node_type(c) {
                "bulletList" | "orderedList" | "taskList" => adf_block(c, &mut nested),
                _ => {
                    let (t, _) = inline(c);
                    if !t.is_empty() {
                        if !text.is_empty() {
                            text.push(' ');
                        }
                        text.push_str(&t);
                    }
                }
            }
        }
    }
    let state = n
        .get("attrs")
        .and_then(|a| a.get("state"))
        .and_then(Value::as_str);
    let (text, marker) = split_checkbox(&text);
    let checked = if task {
        Some(state == Some("DONE"))
    } else {
        marker
    };
    Item {
        text,
        checked,
        nested,
    }
}

/// A leading `[ ]` / `[x]` (also backslash-escaped, as the FRAN convention arrives through some
/// readers — research §4) is a checkbox, not text.
pub fn split_checkbox(text: &str) -> (String, Option<bool>) {
    let t = text.trim_start();
    for (prefix, checked) in [
        ("[ ]", false),
        ("[x]", true),
        ("[X]", true),
        ("\\[ \\]", false),
        ("\\[x\\]", true),
        ("\\[X\\]", true),
        ("[]", false),
    ] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return (rest.trim().to_string(), Some(checked));
        }
    }
    (text.trim().to_string(), None)
}

// ---------- plain text / markdown ----------

fn list_marker(line: &str) -> Option<(bool, &str)> {
    let t = line.trim_start();
    for p in ["- ", "* ", "+ ", "• "] {
        if let Some(rest) = t.strip_prefix(p) {
            return Some((false, rest));
        }
    }
    let digits = t.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0 && digits <= 4 {
        let rest = &t[digits..];
        if let Some(r) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return Some((true, r));
        }
    }
    None
}

fn heading_line(line: &str) -> Option<(u8, String)> {
    let t = line.trim();
    let hashes = t.bytes().take_while(|b| *b == b'#').count();
    if (1..=6).contains(&hashes) && t[hashes..].starts_with(' ') {
        return Some((hashes as u8, t[hashes..].trim().to_string()));
    }
    // Jira wiki markup: `h2. Title`.
    let b = t.as_bytes();
    if b.len() > 4 && b[0] == b'h' && (b'1'..=b'6').contains(&b[1]) && &b[2..4] == b". " {
        return Some((b[1] - b'0', t[4..].trim().to_string()));
    }
    None
}

fn bold_line(line: &str) -> Option<String> {
    let t = line.trim();
    let inner = t
        .strip_prefix("**")
        .and_then(|r| r.strip_suffix("**"))
        .or_else(|| t.strip_prefix("__").and_then(|r| r.strip_suffix("__")))?;
    (!inner.trim().is_empty() && !inner.contains("**")).then(|| inner.trim().to_string())
}

pub fn plain_blocks(s: &str) -> Vec<Block> {
    let mut out: Vec<Block> = Vec::new();
    let mut para: Vec<&str> = Vec::new();
    let mut code: Option<Vec<&str>> = None;

    fn flush(para: &mut Vec<&str>, out: &mut Vec<Block>) {
        if !para.is_empty() {
            out.push(Block::Para {
                text: para.join("\n"),
                bold: false,
            });
            para.clear();
        }
    }

    for line in s.lines() {
        if let Some(buf) = code.as_mut() {
            if line.trim_start().starts_with("```") {
                out.push(Block::Code(buf.join("\n")));
                code = None;
            } else {
                buf.push(line);
            }
            continue;
        }
        if line.trim_start().starts_with("```") {
            flush(&mut para, &mut out);
            code = Some(Vec::new());
        } else if line.trim().is_empty() {
            flush(&mut para, &mut out);
        } else if let Some((level, text)) = heading_line(line) {
            flush(&mut para, &mut out);
            out.push(Block::Heading { level, text });
        } else if let Some(text) = bold_line(line) {
            flush(&mut para, &mut out);
            out.push(Block::Para { text, bold: true });
        } else if let Some((ordered, rest)) = list_marker(line) {
            flush(&mut para, &mut out);
            let (text, checked) = split_checkbox(rest);
            let item = Item {
                text,
                checked,
                nested: Vec::new(),
            };
            match out.last_mut() {
                Some(Block::List { ordered: o, items }) if *o == ordered => items.push(item),
                _ => out.push(Block::List {
                    ordered,
                    items: vec![item],
                }),
            }
        } else {
            para.push(line.trim_end());
        }
    }
    if let Some(buf) = code {
        out.push(Block::Code(buf.join("\n")));
    }
    flush(&mut para, &mut out);
    out
}

// ---------- render ----------

fn render_list(ordered: bool, items: &[Item], indent: usize, out: &mut Vec<String>) {
    for (i, it) in items.iter().enumerate() {
        let pad = "  ".repeat(indent);
        let bullet = if ordered {
            format!("{}.", i + 1)
        } else {
            "-".to_string()
        };
        let check = match it.checked {
            Some(true) => "[x] ",
            Some(false) => "[ ] ",
            None => "",
        };
        out.push(format!("{pad}{bullet} {check}{}", it.text));
        for b in &it.nested {
            if let Block::List { ordered, items } = b {
                render_list(*ordered, items, indent + 1, out);
            }
        }
    }
}

pub fn render(blocks: &[Block]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for b in blocks {
        match b {
            Block::Heading { level, text } => {
                parts.push(format!("{} {text}", "#".repeat(*level as usize)))
            }
            Block::Para { text, bold } => parts.push(if *bold {
                format!("**{text}**")
            } else {
                text.clone()
            }),
            Block::List { ordered, items } => {
                let mut lines = Vec::new();
                render_list(*ordered, items, 0, &mut lines);
                parts.push(lines.join("\n"));
            }
            Block::Code(c) => parts.push(format!("```\n{c}\n```")),
        }
    }
    parts.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fran27_description() -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/jira/rest/issue_FRAN-27.json");
        let v: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        v["fields"]["description"].clone()
    }

    #[test]
    fn flattens_the_fran_27_adf_description() {
        let b = blocks(&fran27_description());
        let headings: Vec<&str> = b.iter().filter_map(Block::heading_text).collect();
        assert!(headings.contains(&"Critères d'acceptation"), "{headings:?}");
        let text = render(&b);
        assert!(text.contains("## Critères d'acceptation"));
        assert!(text.contains("`acli`"), "code marks render as backticks");
        // The FRAN convention: literal `[ ] ` items become checklist items, not text.
        assert!(text.contains("- [ ] "));
        assert!(!text.contains("[ ] [ ]"));
    }

    #[test]
    fn task_items_carry_their_state() {
        let doc = json!({ "type": "doc", "content": [{ "type": "taskList", "content": [
            { "type": "taskItem", "attrs": { "state": "DONE" }, "content": [{ "type": "text", "text": "a" }] },
            { "type": "taskItem", "attrs": { "state": "TODO" }, "content": [{ "type": "text", "text": "b" }] }
        ]}]});
        let b = blocks(&doc);
        let Block::List { items, .. } = &b[0] else {
            panic!()
        };
        assert_eq!(items[0].checked, Some(true));
        assert_eq!(items[1].text, "b");
        assert_eq!(render(&b), "- [x] a\n- [ ] b");
    }

    #[test]
    fn an_all_bold_paragraph_reads_as_a_heading() {
        let doc = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "Acceptance criteria:", "marks": [{ "type": "strong" }] }] },
            { "type": "paragraph", "content": [
                { "type": "text", "text": "half", "marks": [{ "type": "strong" }] },
                { "type": "text", "text": " plain" }
            ]}
        ]});
        let b = blocks(&doc);
        assert_eq!(b[0].heading_text(), Some("Acceptance criteria:"));
        assert_eq!(b[1].heading_text(), None);
    }

    #[test]
    fn plain_text_parses_headings_bold_lines_and_lists() {
        let s = "Intro line\n\n## Acceptance criteria\n- [ ] one\n* two\n1. three\n\nh2. Notes\n**Bold**\n```\ncode\n```";
        let b = plain_blocks(s);
        assert_eq!(
            b[0],
            Block::Para {
                text: "Intro line".into(),
                bold: false
            }
        );
        assert_eq!(b[1].heading_text(), Some("Acceptance criteria"));
        let Block::List {
            ordered: false,
            items,
        } = &b[2]
        else {
            panic!("{b:?}")
        };
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].text, "one");
        assert_eq!(items[0].checked, Some(false));
        assert!(matches!(&b[3], Block::List { ordered: true, .. }));
        assert_eq!(b[4].heading_text(), Some("Notes"));
        assert_eq!(b[5].heading_text(), Some("Bold"));
        assert_eq!(b[6], Block::Code("code".into()));
    }

    #[test]
    fn escaped_checkboxes_are_recognised() {
        assert_eq!(split_checkbox("\\[ \\] a"), ("a".into(), Some(false)));
        assert_eq!(split_checkbox("[x] b"), ("b".into(), Some(true)));
        assert_eq!(split_checkbox("c [ ]"), ("c [ ]".into(), None));
    }

    #[test]
    fn non_documents_are_empty() {
        assert!(blocks(&Value::Null).is_empty());
        assert_eq!(to_text(&json!(3)), "");
    }
}
