//! orchestrator FR-3/FR-4: the per-turn argv an orchestrator session adds to
//! `claude`. Resolved at turn time (project roots come from the live registry)
//! and never stored — `Session.extra_args` stays what the user chose, so the
//! prompt cannot reach a record.

use super::prompt::{self, ScopeProject};
use super::OrchestratorConfig;

/// Tools an orchestrator never has (FR-3): Bash is its only shell.
pub(crate) const DISALLOWED_TOOLS: [&str; 5] =
    ["Edit", "MultiEdit", "Write", "NotebookEdit", "PowerShell"];

/// jira-epic-cohorte FR-30 (D8): an epic orchestrator reads text other people wrote, so it runs
/// without the user's own settings files — no `allow` rule, hook, `defaultMode` or MCP server
/// from user, project or local settings. The joined form, so that no empty argument has to
/// survive a Windows command line.
///
/// Probed on CLI 2.1.345 (EP-5, with no model call, `/cost` as the only input): the hooks of the
/// three sources and their `defaultMode` stop applying, a `--settings` hook still runs, and the
/// user, project and local MCP servers are gone. It is **not** `--settings`, which
/// `claude_auto::effective_mode` would read as a profile's and fall back to `acceptEdits`,
/// losing the conductor's `hard_deny`.
pub(crate) const NO_SETTING_SOURCES: &str = "--setting-sources=";

/// Pure. The permission mode is not here: it is the session's own
/// (`super::PERMISSION_MODE`), passed on every turn like any other session's.
pub(crate) fn extra_args(config: &OrchestratorConfig, scope: &[ScopeProject]) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    if config.epic.is_some() {
        args.push(NO_SETTING_SOURCES.into());
    }
    args.push("--disallowedTools".into());
    args.extend(DISALLOWED_TOOLS.iter().map(|t| t.to_string()));
    for p in scope {
        args.extend(["--add-dir".into(), p.root.clone()]);
    }
    args.extend([
        "--append-system-prompt".into(),
        prompt::build(config, scope),
    ]);
    args
}

#[cfg(test)]
mod tests {
    use super::super::testutil::config;
    use super::*;

    fn scope() -> Vec<ScopeProject> {
        vec![
            ScopeProject {
                name: "orbit".into(),
                root: "/w/orbit".into(),
            },
            ScopeProject {
                name: "docs".into(),
                root: "/w/docs".into(),
            },
        ]
    }

    fn pos(args: &[String], flag: &str) -> usize {
        args.iter().position(|a| a == flag).unwrap()
    }

    #[test]
    fn carries_disallowed_tools_add_dirs_and_the_prompt() {
        let args = extra_args(&config(), &scope());
        assert!(!args.iter().any(|a| a == "--permission-mode"));
        let d = pos(&args, "--disallowedTools");
        assert_eq!(
            &args[d + 1..d + 6],
            ["Edit", "MultiEdit", "Write", "NotebookEdit", "PowerShell"]
        );
        let dirs: Vec<&str> = args
            .windows(2)
            .filter(|w| w[0] == "--add-dir")
            .map(|w| w[1].as_str())
            .collect();
        assert_eq!(dirs, ["/w/orbit", "/w/docs"]);
        let a = pos(&args, "--append-system-prompt");
        assert_eq!(a, args.len() - 2);
        assert!(args[a + 1].contains("Never edit"));
    }

    #[test]
    fn a_scope_with_no_resolvable_project_adds_no_add_dir() {
        let args = extra_args(&config(), &[]);
        assert!(!args.iter().any(|a| a == "--add-dir"));
        assert!(args.iter().any(|a| a == "--disallowedTools"));
    }

    /// FR-30: only an epic orchestrator leaves the user's settings files out, saved ones included
    /// (the argv is rebuilt from the persisted config on every turn).
    #[test]
    fn only_an_epic_orchestrator_drops_the_users_setting_sources() {
        let plain = extra_args(&config(), &scope());
        assert!(!plain.iter().any(|a| a.starts_with("--setting-sources")));
        let epic = super::super::ticket::testutil::epic_config();
        let saved: OrchestratorConfig =
            serde_json::from_value(serde_json::to_value(&epic).unwrap()).unwrap();
        let args = extra_args(&saved, &scope());
        assert_eq!(args[0], "--setting-sources=");
        assert!(!args
            .iter()
            .any(|a| a == "--settings" || a.starts_with("--settings=")));
    }

    /// The prompt is real text in the argv (positive control for the
    /// absence checks in `commands`' and `persistence`' sentinel tests).
    #[test]
    fn the_prompt_rides_the_argv() {
        let mut c = config();
        c.goal = "SENTINEL-PROMPT-7f3a".into();
        let args = extra_args(&c, &scope());
        assert!(args.iter().any(|a| a.contains("SENTINEL-PROMPT-7f3a")));
    }
}
