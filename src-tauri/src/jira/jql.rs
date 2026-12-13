//! FR-16: a mapping's query, wrapped so no other project comes back —
//! `(<jql>) AND project = "KEY" ORDER BY …` (jira-multi-account FR-29). A user `ORDER BY` moves
//! after the wrapper; without one, `ORDER BY updated DESC`. The key is quoted (it may spell a JQL
//! keyword) and was validated against FR-8 before it gets here. Unbalanced parentheses are refused
//! locally — they are the one way a filter could escape its own group — and the caller still drops
//! any row of another project, so the clause is not the only guarantee.

use crate::ipc::{AppError, ErrorCode};
use serde_json::json;

const DEFAULT_ORDER: &str = "ORDER BY updated DESC";

/// Splits `jql` at its top-level `ORDER BY` (outside quotes, case-insensitive), checking the
/// filter's parentheses on the way.
fn split(jql: &str) -> Result<(&str, Option<&str>), AppError> {
    let b = jql.as_bytes();
    let mut quote: Option<u8> = None;
    let mut depth: i32 = 0;
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if let Some(q) = quote {
            if c == b'\\' {
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
            }
        } else {
            match c {
                b'"' | b'\'' => quote = Some(c),
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth < 0 {
                        return Err(unbalanced());
                    }
                }
                _ => {
                    let boundary =
                        i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
                    if depth == 0 && boundary && is_order_by(&b[i..]) {
                        return Ok((&jql[..i], Some(jql[i..].trim())));
                    }
                }
            }
        }
        i += 1;
    }
    if quote.is_some() {
        return Err(invalid("Unterminated quote in the JQL."));
    }
    if depth != 0 {
        return Err(unbalanced());
    }
    Ok((jql, None))
}

fn is_order_by(rest: &[u8]) -> bool {
    let word = |s: &[u8], w: &[u8]| s.len() >= w.len() && s[..w.len()].eq_ignore_ascii_case(w);
    if !word(rest, b"order") {
        return false;
    }
    let after = &rest[5..];
    let ws = after.iter().take_while(|c| c.is_ascii_whitespace()).count();
    ws > 0
        && word(&after[ws..], b"by")
        && after[ws + 2..]
            .first()
            .is_none_or(|c| !(c.is_ascii_alphanumeric() || *c == b'_'))
}

pub fn invalid(message: &str) -> AppError {
    AppError::with_detail(
        ErrorCode::JiraJqlInvalid,
        message,
        json!({ "message": message }),
    )
}

fn unbalanced() -> AppError {
    invalid("Unbalanced parentheses in the JQL.")
}

pub fn wrap(user_jql: &str, key: &str) -> Result<String, AppError> {
    let (filter, order) = split(user_jql)?;
    let filter = filter.trim();
    let clause = format!("project = \"{key}\"");
    let body = if filter.is_empty() {
        clause
    } else {
        format!("({filter}) AND {clause}")
    };
    Ok(format!("{body} {}", order.unwrap_or(DEFAULT_ORDER)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_the_default_jql_with_the_mapped_key() {
        assert_eq!(
            wrap(crate::jira::DEFAULT_JQL, "ORB").unwrap(),
            "(assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done) \
             AND project = \"ORB\" ORDER BY updated DESC"
        );
    }

    #[test]
    fn a_user_order_by_moves_after_the_wrapper() {
        assert_eq!(
            wrap("status = Open order  by priority DESC, key", "A_1").unwrap(),
            "(status = Open) AND project = \"A_1\" order  by priority DESC, key"
        );
        // A quoted field may follow at once.
        assert_eq!(
            wrap("status = Open ORDER BY\"Story Points\"", "ORB").unwrap(),
            "(status = Open) AND project = \"ORB\" ORDER BY\"Story Points\""
        );
        assert_eq!(
            wrap("ORDER BY created", "ORB").unwrap(),
            "project = \"ORB\" ORDER BY created"
        );
    }

    #[test]
    fn order_by_inside_quotes_or_words_is_not_a_clause() {
        assert_eq!(
            wrap("summary ~ \"order by me\" AND reorder by = 1", "ORB").unwrap(),
            "(summary ~ \"order by me\" AND reorder by = 1) AND project = \"ORB\" ORDER BY updated DESC"
        );
    }

    #[test]
    fn a_filter_cannot_escape_its_group() {
        for bad in ["x) OR (project = SECRET", "(a", "a)", "summary ~ \"open"] {
            let e = wrap(bad, "ORB").unwrap_err();
            assert_eq!(e.code, ErrorCode::JiraJqlInvalid, "{bad}");
            assert!(e.detail.unwrap()["message"].is_string());
        }
        // Parentheses inside a quoted string are text.
        assert!(wrap("summary ~ \"a) OR (b\"", "ORB").is_ok());
    }

    #[test]
    fn an_empty_jql_lists_the_whole_project() {
        assert_eq!(
            wrap("  ", "ORB").unwrap(),
            "project = \"ORB\" ORDER BY updated DESC"
        );
    }
}
