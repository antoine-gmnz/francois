//! orchestrator FR-3/FR-4: the per-turn argv an orchestrator session adds to
//! `claude`. Resolved at turn time (project roots come from the live registry)
//! and never stored — `Session.extra_args` stays what the user chose, so the
//! prompt cannot reach a record.

use super::prompt::{self, ScopeProject};
use super::OrchestratorConfig;

/// Tools an orchestrator never has (FR-3): Bash is its only shell.
pub(crate) const DISALLOWED_TOOLS: [&str; 5] =
    ["Edit", "MultiEdit", "Write", "NotebookEdit", "PowerShell"];

/// Pure. `--permission-mode default` is explicit because the absence of the flag
/// would let the user's own `defaultMode` (say `acceptEdits`) apply.
pub(crate) fn extra_args(config: &OrchestratorConfig, scope: &[ScopeProject]) -> Vec<String> {
    let mut args: Vec<String> = vec!["--permission-mode".into(), "default".into()];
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
    fn carries_default_mode_disallowed_tools_add_dirs_and_the_prompt() {
        let args = extra_args(&config(), &scope());
        assert_eq!(&args[..2], ["--permission-mode", "default"]);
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
