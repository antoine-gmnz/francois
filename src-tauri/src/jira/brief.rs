//! FR-14: the brief — the draft of a ticket session's first message, composed by the core.
//!
//! In order: `Jira <KEY> · <url>`, the summary, the description with the criteria section
//! removed, a numbered *Acceptance criteria* list, then *Comments* (the last 10, oldest first,
//! `<author> · <date>: <body>`). At most 32 KiB: comments are dropped oldest-first, then the
//! description is cut with `…`. The criteria are never cut. Attachments are never included.

use super::JiraComment;

pub const BRIEF_MAX: usize = 32 * 1024;
const ELLIPSIS: &str = "…";

pub struct BriefParts<'a> {
    pub key: &'a str,
    pub url: &'a str,
    pub summary: &'a str,
    pub description: &'a str,
    pub criteria: &'a [String],
    /// Oldest first.
    pub comments: &'a [JiraComment],
}

fn date(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn assemble(p: &BriefParts, description: &str, comments: &[JiraComment]) -> String {
    let mut parts: Vec<String> = Vec::new();
    parts.push(if p.url.is_empty() {
        format!("Jira {}", p.key)
    } else {
        format!("Jira {} · {}", p.key, p.url)
    });
    parts.push(p.summary.trim().to_string());
    if !description.trim().is_empty() {
        parts.push(description.trim().to_string());
    }
    if !p.criteria.is_empty() {
        let mut s = String::from("Acceptance criteria");
        for (i, c) in p.criteria.iter().enumerate() {
            s.push_str(&format!("\n{}. {c}", i + 1));
        }
        parts.push(s);
    }
    if !comments.is_empty() {
        let mut s = String::from("Comments");
        for c in comments {
            s.push_str(&format!(
                "\n{} · {}: {}",
                c.author,
                date(c.created_at),
                c.body.trim()
            ));
        }
        parts.push(s);
    }
    parts.join("\n\n")
}

/// Cuts `s` to at most `max` bytes on a char boundary.
fn cut(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub fn compose(p: &BriefParts) -> String {
    let comments = if p.comments.len() > super::COMMENTS_MAX as usize {
        &p.comments[p.comments.len() - super::COMMENTS_MAX as usize..]
    } else {
        p.comments
    };
    let mut skip = 0;
    let mut out = assemble(p, p.description, comments);
    while out.len() > BRIEF_MAX && skip < comments.len() {
        skip += 1;
        out = assemble(p, p.description, &comments[skip..]);
    }
    if out.len() <= BRIEF_MAX {
        return out;
    }
    // Still over with no comments: cut the description, keeping room for the ellipsis.
    let fixed = assemble(p, "", &[]).len() + "\n\n".len() + ELLIPSIS.len();
    let room = BRIEF_MAX.saturating_sub(fixed);
    let desc = cut(p.description.trim(), room).trim_end();
    if desc.is_empty() {
        return assemble(p, "", &[]);
    }
    assemble(p, &format!("{desc}{ELLIPSIS}"), &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn comment(i: i64, body: &str) -> JiraComment {
        JiraComment {
            id: i.to_string(),
            author: format!("Author {i}"),
            created_at: 1_765_324_800_000 + i * 86_400_000, // 2025-12-10 + i days
            body: body.to_string(),
        }
    }

    #[test]
    fn composes_in_the_spec_order() {
        let criteria = vec!["state survives".to_string(), "retry works".to_string()];
        let comments = vec![comment(0, "first"), comment(1, "second")];
        let b = compose(&BriefParts {
            key: "ORB-412",
            url: "https://acme.atlassian.net/browse/ORB-412",
            summary: "OAuth state lost",
            description: "The callback drops it.",
            criteria: &criteria,
            comments: &comments,
        });
        assert_eq!(
            b,
            "Jira ORB-412 · https://acme.atlassian.net/browse/ORB-412\n\nOAuth state lost\n\n\
             The callback drops it.\n\nAcceptance criteria\n1. state survives\n2. retry works\n\n\
             Comments\nAuthor 0 · 2025-12-10: first\nAuthor 1 · 2025-12-11: second"
        );
    }

    #[test]
    fn empty_sections_are_left_out() {
        let b = compose(&BriefParts {
            key: "A_1-7",
            url: "",
            summary: "S",
            description: "  ",
            criteria: &[],
            comments: &[],
        });
        assert_eq!(b, "Jira A_1-7\n\nS");
    }

    #[test]
    fn keeps_only_the_last_ten_comments() {
        let comments: Vec<_> = (0..12).map(|i| comment(i, "c")).collect();
        let b = compose(&BriefParts {
            key: "K-1",
            url: "",
            summary: "S",
            description: "",
            criteria: &[],
            comments: &comments,
        });
        assert!(!b.contains("Author 1 ·"));
        assert!(b.contains("Author 2 ·"));
        assert!(b.contains("Author 11 ·"));
    }

    #[test]
    fn over_32_kib_drops_comments_oldest_first_then_cuts_the_description() {
        let big = "y".repeat(12 * 1024);
        let comments: Vec<_> = (0..3).map(|i| comment(i, &big)).collect();
        let criteria = vec!["z".repeat(400)];
        let b = compose(&BriefParts {
            key: "K-1",
            url: "",
            summary: "S",
            description: "short",
            criteria: &criteria,
            comments: &comments,
        });
        assert!(b.len() <= BRIEF_MAX);
        assert!(!b.contains("Author 0 ·"), "oldest dropped first");
        assert!(b.contains("Author 2 ·"));

        let huge = "é".repeat(40 * 1024);
        let b = compose(&BriefParts {
            key: "K-1",
            url: "",
            summary: "S",
            description: &huge,
            criteria: &criteria,
            comments: &comments,
        });
        assert!(b.len() <= BRIEF_MAX, "{}", b.len());
        assert!(!b.contains("Comments"));
        assert!(b.contains(&format!("é{ELLIPSIS}")));
        assert!(
            b.ends_with(&format!("1. {}", criteria[0])),
            "criteria never cut"
        );
    }
}
