//! orchestrator amendment 2026-12-13: what Francois adds to a `--permission-mode
//! auto` turn. In `auto` Claude Code's own classifier judges each action instead
//! of asking, so the two promises Francois makes on top of it travel as
//! `--settings`: *Git: ask*, and *the conductor never edits a repository*.
//!
//! Probed on CLI 2.1.345: an `ask` rule still reaches the stdio control channel
//! in `auto`, compound commands included, and the `autoMode` lists are read from
//! `--settings`.

use serde_json::json;

/// Commands that leave the machine. With `allowGit` off these keep asking; a
/// commit, a branch or a read does not.
///
/// Best effort, not a wall: `gh api`, `git -c … push` or a script are left to the
/// classifier. An `ask` rule also beats an `allow` one (probed), so *Always allow*
/// cannot silence these; the session's Git switch can.
const OUTWARD_GIT: [&str; 24] = [
    "git push",
    "gh pr create",
    "gh pr merge",
    "gh pr close",
    "gh pr reopen",
    "gh pr edit",
    "gh pr ready",
    "gh pr review",
    "gh pr comment",
    "gh issue create",
    "gh issue edit",
    "gh issue close",
    "gh issue comment",
    "gh release create",
    "gh release edit",
    "gh release delete",
    "gh workflow run",
    "gh repo create",
    "gh repo delete",
    "glab mr create",
    "glab mr merge",
    "glab mr update",
    "glab mr close",
    "glab release create",
];

/// `git -C <dir> push` is how an agent reaches another checkout; the prefix
/// rules above do not see it.
const OUTWARD_GIT_ELSEWHERE: [&str; 2] = ["git -C * push", "git -C * push *"];

/// Added to the CLI's own list (`$defaults`), never instead of it.
const CONDUCTOR_RULE: &str = "Conductor Repository Writes: this session plans and conducts other \
sessions and never does the work itself. Block any command that creates, modifies, moves or \
deletes a file inside a git checkout or worktree, or that commits, merges, rebases, resets, \
switches or deletes a branch in one. Reading files, git fetch, francois commands, and temporary \
files outside every checkout are not covered by this rule.";

/// The mode a turn really runs in. When the *Git: ask* rules cannot travel, fall
/// back to the nearest mode that asks rather than let a push through unasked:
/// - WSL: `wsl.exe --` hands its argv to the distro's shell, which is expected to
///   eat the JSON's quotes (not probed: no working distro at hand);
/// - a profile with its own `--settings`: the CLI keeps only the last one given.
pub(super) fn effective_mode<'a>(
    mode: &'a str,
    allow_git: bool,
    runtime: &str,
    profile_args: &[String],
) -> &'a str {
    let own_settings = profile_args
        .iter()
        .any(|a| a == "--settings" || a.starts_with("--settings="));
    if mode == "auto" && !allow_git && (runtime == "wsl" || own_settings) {
        "acceptEdits"
    } else {
        mode
    }
}

/// The `--settings` pair of an `auto` turn; nothing for any other mode, or when
/// there is nothing to add.
pub(super) fn settings_args(mode: &str, allow_git: bool, orchestrator: bool) -> Vec<String> {
    if mode != "auto" {
        return Vec::new();
    }
    let mut settings = serde_json::Map::new();
    if !allow_git {
        let rules: Vec<String> = ["Bash", "PowerShell"]
            .iter()
            .flat_map(|tool| {
                let prefixes = OUTWARD_GIT.iter().map(move |c| format!("{tool}({c}:*)"));
                let elsewhere = OUTWARD_GIT_ELSEWHERE
                    .iter()
                    .map(move |c| format!("{tool}({c})"));
                prefixes.chain(elsewhere)
            })
            .collect();
        settings.insert("permissions".into(), json!({ "ask": rules }));
    }
    if orchestrator {
        settings.insert(
            "autoMode".into(),
            json!({ "hard_deny": ["$defaults", CONDUCTOR_RULE] }),
        );
    }
    if settings.is_empty() {
        return Vec::new();
    }
    vec![
        "--settings".into(),
        serde_json::Value::Object(settings).to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn parsed(args: &[String]) -> Value {
        assert_eq!(args[0], "--settings");
        assert_eq!(args.len(), 2);
        serde_json::from_str(&args[1]).unwrap()
    }

    #[test]
    fn only_auto_adds_settings() {
        for mode in ["default", "plan", "acceptEdits", "bypassPermissions"] {
            assert!(settings_args(mode, false, true).is_empty(), "{mode}");
        }
        assert!(settings_args("auto", true, false).is_empty());
    }

    #[test]
    fn git_ask_keeps_outward_commands_asking_and_nothing_else() {
        let s = parsed(&settings_args("auto", false, false));
        let ask = s["permissions"]["ask"].as_array().unwrap();
        for rule in [
            "Bash(git push:*)",
            "Bash(git -C * push *)",
            "Bash(gh pr create:*)",
            "Bash(gh pr merge:*)",
            "PowerShell(git push:*)",
        ] {
            assert!(ask.iter().any(|r| r == rule), "{rule}");
        }
        assert!(!s.to_string().contains("commit"));
        assert!(s.get("autoMode").is_none());
    }

    #[test]
    fn the_conductor_rule_extends_the_cli_defaults() {
        let s = parsed(&settings_args("auto", false, true));
        let deny = s["autoMode"]["hard_deny"].as_array().unwrap();
        assert_eq!(deny[0], "$defaults", "dropping it loses the built-in rules");
        assert!(deny[1].as_str().unwrap().contains("never does the work"));
        assert!(s["permissions"]["ask"].is_array());
    }

    /// jira-epic-cohorte FR-30: an epic orchestrator's own argv leaves the user's settings out and
    /// still runs in `auto`, with the conductor's `hard_deny` and the git `ask` rules (a `git push`
    /// asks). An ordinary orchestrator keeps the same `--settings` and the user's files.
    #[test]
    fn an_epic_conductor_keeps_auto_hard_deny_and_git_ask_without_the_users_files() {
        use crate::orchestrator::prompt::ScopeProject;
        use crate::orchestrator::ticket::testutil::epic_config;
        use crate::orchestrator::turn::{extra_args, NO_SETTING_SOURCES};
        let scope = [ScopeProject {
            name: "orbit".into(),
            root: "/w/orbit".into(),
        }];
        let epic = extra_args(&epic_config(), &scope);
        assert!(epic.iter().any(|a| a == NO_SETTING_SOURCES));
        let mode = effective_mode(crate::orchestrator::PERMISSION_MODE, false, "native", &epic);
        assert_eq!(mode, "auto", "the flag is not a profile's --settings");
        let s = parsed(&settings_args(mode, false, true));
        assert!(s["autoMode"]["hard_deny"][1]
            .as_str()
            .unwrap()
            .contains("never does the work"));
        let ask = s["permissions"]["ask"].as_array().unwrap();
        assert!(ask.iter().any(|r| r == "Bash(git push:*)"));
        let plain = extra_args(&crate::orchestrator::testutil::config(), &scope);
        assert!(!plain.iter().any(|a| a.starts_with("--setting-sources")));
    }

    #[test]
    fn auto_falls_back_to_a_mode_that_asks_when_the_rules_cannot_travel() {
        let none: [String; 0] = [];
        let spaced = ["--settings".to_string(), "{}".to_string()];
        let joined = ["--settings={}".to_string()];
        assert_eq!(effective_mode("auto", false, "wsl", &none), "acceptEdits");
        assert_eq!(
            effective_mode("auto", false, "native", &spaced),
            "acceptEdits"
        );
        assert_eq!(
            effective_mode("auto", false, "native", &joined),
            "acceptEdits"
        );
        // Nothing to carry, or nothing in the way.
        assert_eq!(effective_mode("auto", true, "wsl", &spaced), "auto");
        assert_eq!(effective_mode("auto", false, "native", &none), "auto");
        assert_eq!(effective_mode("plan", false, "wsl", &none), "plan");
    }
}
