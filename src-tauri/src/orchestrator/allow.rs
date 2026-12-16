//! orchestrator FR-5: the `francois` auto-allow grammar. Pure; unit-tested.
//!
//! The permission control channel (`session::control`) consults this for an
//! orchestrator session's `Bash` requests only. Two shapes pass, and nothing
//! else — every other command still asks:
//!
//! - **(a)** one companion invocation: first word `francois`, second word one
//!   of [`COMPANION_VERBS`], no shell metacharacter that could chain, pipe,
//!   substitute or redirect, tokenized with POSIX shell-word rules;
//! - **(b)** the plan heredoc: an exact first line with a **quoted** tag (so
//!   the shell expands nothing in the body), a body that never repeats the tag
//!   (bash ends a heredoc at the first delimiter line and would run the rest),
//!   and the tag alone on the last line.

/// Shape (a)'s second word. `ext` (install/remove) and every verb forwarded to
/// the app are deliberately absent.
const COMPANION_VERBS: [&str; 4] = ["version", "sessions", "agents", "session"];

/// Shape (a)'s refusal set, matched on the raw string (inside quotes too).
const FORBIDDEN: [&str; 9] = [";", "&", "|", "`", "$(", ">", "<", "\n", "\r"];

/// True iff `command` is exactly one of the two FR-5 shapes.
pub(crate) fn is_auto_allowed(command: &str) -> bool {
    let command = command.trim();
    is_companion_invocation(command) || is_plan_heredoc(command)
}

/// Shape (a).
fn is_companion_invocation(command: &str) -> bool {
    if FORBIDDEN.iter().any(|f| command.contains(f)) {
        return false;
    }
    let Some(words) = shell_words(command) else {
        return false;
    };
    matches!(
        words.as_slice(),
        [first, second, ..] if first == "francois" && COMPANION_VERBS.contains(&second.as_str())
    )
}

/// Shape (b). Lines split on `\n`; a `\r` anywhere in the first line fails the
/// exact match, and a body line carrying one is not the delimiter to bash
/// either.
fn is_plan_heredoc(command: &str) -> bool {
    let lines: Vec<&str> = command.split('\n').collect();
    let [first, body @ .., last] = lines.as_slice() else {
        return false;
    };
    let Some(tag) = heredoc_tag(first) else {
        return false;
    };
    *last == tag && !body.contains(&tag)
}

/// The tag of an exact first line
/// `francois session spawn --plan - [--parent <word>] [--json] <<'<TAG>'`,
/// single-space separated, nothing after the closing quote.
fn heredoc_tag(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("francois session spawn --plan - ")?;
    let rest = match rest.strip_prefix("--parent ") {
        Some(after) => {
            let (word, tail) = after.split_once(' ')?;
            if !is_plain_word(word) {
                return None;
            }
            tail
        }
        None => rest,
    };
    let rest = rest.strip_prefix("--json ").unwrap_or(rest);
    let tag = rest.strip_prefix("<<'")?.strip_suffix('\'')?;
    let tag_ok = !tag.is_empty() && tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    tag_ok.then_some(tag)
}

/// `--parent`'s value: a session id or name with no shell meaning at all.
fn is_plain_word(word: &str) -> bool {
    !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

/// POSIX shell-word splitting: blanks separate words, `'…'` is literal,
/// `"…"` honours `\` before `$ \` " \` only, a bare `\` escapes the next
/// character. `None` on an unbalanced quote or a trailing backslash.
fn shell_words(s: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            '\'' => {
                in_word = true;
                loop {
                    match chars.next()? {
                        '\'' => break,
                        ch => word.push(ch),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next()? {
                        '"' => break,
                        '\\' => match chars.next()? {
                            ch @ ('$' | '`' | '"' | '\\') => word.push(ch),
                            ch => {
                                word.push('\\');
                                word.push(ch);
                            }
                        },
                        ch => word.push(ch),
                    }
                }
            }
            '\\' => {
                in_word = true;
                word.push(chars.next()?);
            }
            ch => {
                in_word = true;
                word.push(ch);
            }
        }
    }
    if in_word {
        words.push(word);
    }
    Some(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_companion_invocations_pass() {
        for cmd in [
            "francois sessions",
            "francois version",
            "francois agents --status",
            "francois session status abc-123",
            "francois session wait abc --timeout 30",
            "  francois sessions --json  ",
            "francois session status 'my session'",
            "francois\tsessions",
        ] {
            assert!(is_auto_allowed(cmd), "{cmd:?} should pass");
        }
    }

    /// FR-5(a): one unit test per forbidden character — raw and inside quotes
    /// it asks, and the same command without it passes, so the character is
    /// provably the cause.
    macro_rules! forbidden_char_asks {
        ($($name:ident => $bad:expr),* $(,)?) => {$(
            #[test]
            fn $name() {
                assert!(is_auto_allowed("francois session status x"));
                let raw = format!("francois session status x{}y", $bad);
                assert!(!is_auto_allowed(&raw), "{raw:?} must ask");
                let quoted = format!("francois session status 'x{}y'", $bad);
                assert!(!is_auto_allowed(&quoted), "{quoted:?} must ask");
            }
        )*};
    }
    forbidden_char_asks! {
        forbidden_semicolon_asks => ";",
        forbidden_ampersand_asks => "&",
        forbidden_pipe_asks => "|",
        forbidden_backtick_asks => "`",
        forbidden_command_substitution_asks => "$(",
        forbidden_redirect_out_asks => ">",
        forbidden_redirect_in_asks => "<",
        forbidden_newline_asks => "\n",
        forbidden_carriage_return_asks => "\r",
    }

    #[test]
    fn acceptance_counterexamples_ask() {
        // §9: the four named shapes that must still ask.
        assert!(!is_auto_allowed("francois sessions; rm -rf ."));
        assert!(!is_auto_allowed("echo | francois sessions"));
        assert!(!is_auto_allowed(
            "francois session spawn --plan - <<EOF\n{}\nEOF"
        ));
        assert!(!is_auto_allowed("francois ext install x"));
    }

    #[test]
    fn only_a_literal_francois_first_word_with_a_listed_verb_passes() {
        for cmd in [
            "francois",
            "francois ext list",
            "francois open .",
            "FOO=1 francois sessions",
            "/usr/bin/francois sessions",
            "francoisx sessions",
            "sudo francois sessions",
            "francois 'sessions",
            "francois sessions \\",
            "",
            "git status",
        ] {
            assert!(!is_auto_allowed(cmd), "{cmd:?} must ask");
        }
    }

    #[test]
    fn shell_words_follow_posix_quoting() {
        assert_eq!(
            shell_words(r#"a 'b c' "d \" e" f\ g "h\x""#).unwrap(),
            vec!["a", "b c", "d \" e", "f g", "h\\x"]
        );
        assert_eq!(shell_words("''").unwrap(), vec![""]);
        assert!(shell_words("a \"b").is_none());
        assert!(shell_words("a\\").is_none());
    }

    #[test]
    fn quoted_plan_heredoc_passes_with_any_body() {
        for cmd in [
            "francois session spawn --plan - <<'EOF'\n{\"steps\":[]}\nEOF",
            "francois session spawn --plan - --json <<'PLAN'\n$(rm -rf .); `x` | y > z\nPLAN",
            "francois session spawn --plan - --parent 1b2c-3d --json <<'EOF'\n{}\nEOF\n",
            "francois session spawn --plan - --parent orch_1 <<'E_1'\na\n\nb\nE_1",
            "francois session spawn --plan - <<'EOF'\nEOF",
        ] {
            assert!(is_auto_allowed(cmd), "{cmd:?} should pass");
        }
    }

    #[test]
    fn heredoc_first_line_must_match_exactly() {
        for first in [
            "francois session spawn --plan - <<EOF",     // unquoted tag
            "francois session spawn --plan - <<\"EOF\"", // double-quoted tag
            "francois session spawn --plan - <<-'EOF'",  // <<- form
            "francois session spawn --plan -  <<'EOF'",  // double space
            "francois session spawn --plan - <<'EOF' && rm -rf .", // trailing command
            "francois session spawn --plan - <<'EOF'; rm x", // trailing ;
            "francois session spawn --plan - --json --parent p <<'EOF'", // wrong order
            "francois session spawn --plan - --parent $(id) <<'EOF'", // metachar parent
            "francois session spawn --plan - --parent 'p' <<'EOF'", // quoted parent
            "francois session spawn --plan - <<'E-F'",   // tag charset
            "francois session spawn --plan - <<''",      // empty tag
            "francois session spawn --plan plan.json <<'EOF'", // not stdin
            "francois ext install --plan - <<'EOF'",     // wrong verb
            "francois session spawn --plan - <<'EOF'\r", // CRLF first line
        ] {
            let tag = if first.contains("E-F") { "E-F" } else { "EOF" };
            let cmd = format!("{first}\n{{}}\n{tag}");
            assert!(!is_auto_allowed(&cmd), "{cmd:?} must ask");
        }
    }

    #[test]
    fn early_terminator_in_the_body_asks() {
        // bash ends the heredoc at the FIRST delimiter line and runs the rest.
        assert!(!is_auto_allowed(
            "francois session spawn --plan - <<'EOF'\n{}\nEOF\nrm -rf .\nEOF"
        ));
    }

    #[test]
    fn heredoc_must_end_on_its_tag() {
        assert!(!is_auto_allowed(
            "francois session spawn --plan - <<'EOF'\n{}\nEOF2"
        ));
        assert!(!is_auto_allowed(
            "francois session spawn --plan - <<'EOF'\n{}\nEOF\nrm -rf ."
        ));
        assert!(!is_auto_allowed("francois session spawn --plan - <<'EOF'"));
    }

    /// jira-epic-cohorte FR-5 amended: no `cohorte` command enters the auto-allow, in any shape.
    #[test]
    fn no_cohorte_command_is_auto_allowed() {
        for c in [
            "cohorte take ORB-412 --detach",
            "cohorte autopilot orb-412 --detach",
            "cohorte ticket create --status validate",
            "cohorte checkpoint orb-412 yes",
            "francois cohorte take ORB-412",
            "francois session status s1; cohorte take ORB-1",
            "francois session status s1 && cohorte take ORB-1",
            "cohorte ui",
        ] {
            assert!(!is_auto_allowed(c), "{c}");
        }
    }
}
