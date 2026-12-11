//! FR-15: `{slug}` — the summary lowercased, every run of characters outside `[a-z0-9]` replaced
//! by `-`, trimmed of `-`, cut to at most 40 characters at the last `-` before the limit (hard
//! at 40 when there is none). Empty ⇒ the key lowercased. Never contains `_`.

pub const SLUG_MAX: usize = 40;

#[cfg_attr(not(test), allow(dead_code))] // rendered into names/branches by JI-3/JI-4
pub fn slug(summary: &str, key: &str) -> String {
    let mut s = String::with_capacity(summary.len());
    let mut dash = false;
    for c in summary.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            s.push(c);
            dash = false;
        } else if !dash {
            s.push('-');
            dash = true;
        }
    }
    let s = s.trim_matches('-');
    let s = if s.len() <= SLUG_MAX {
        s.to_string()
    } else if s.as_bytes()[SLUG_MAX] == b'-' {
        s[..SLUG_MAX].to_string()
    } else {
        let head = &s[..SLUG_MAX];
        match head.rfind('-') {
            Some(i) => head[..i].to_string(),
            None => head.to_string(),
        }
    };
    let s = s.trim_matches('-').to_string();
    if s.is_empty() {
        key.to_lowercase().replace('_', "-")
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spec_example() {
        assert_eq!(
            slug(
                "OAuth state lost when the callback is retried twice",
                "ORB-412"
            ),
            "oauth-state-lost-when-the-callback-is"
        );
    }

    #[test]
    fn runs_collapse_and_accents_are_not_letters() {
        assert_eq!(slug("  Fix: état -- perdu!! ", "K-1"), "fix-tat-perdu");
        assert_eq!(slug("snake_case_name", "K-1"), "snake-case-name");
    }

    #[test]
    fn hard_cut_without_a_dash_and_exact_cut_on_a_dash() {
        assert_eq!(slug(&"a".repeat(60), "K-1"), "a".repeat(40));
        let exact = format!("{} tail", "b".repeat(40));
        assert_eq!(slug(&exact, "K-1"), "b".repeat(40));
    }

    #[test]
    fn empty_falls_back_to_the_key() {
        assert_eq!(slug("ÉÉÉ !!!", "ORB-412"), "orb-412");
        assert_eq!(slug("", "A_1-7"), "a-1-7");
    }
}
