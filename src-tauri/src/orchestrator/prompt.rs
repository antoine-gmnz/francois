//! orchestrator FR-4: the text appended to every orchestrator turn.
//!
//! Core-only: built at argv time (`turn::extra_args`) and never stored, so no
//! IPC payload, event or persisted file can carry it.

use super::{ChildDefaults, OrchestratorConfig};

/// The companion CLI, whole: a conductor has no other way to learn it, and
/// every gap here was paid in real runs with `--help` calls, refused plans and
/// reads of Francois' own sources. Keep it in step with
/// `packaging/npm/lib/{companion,spawn}.js` and `cli/spawn.rs`
/// (`the_example_plan_is_valid` and the packaging drift test hold it there).
pub(super) const CLI_REFERENCE: &str = r#"
You drive the fleet through the `francois` CLI, in Bash. This is the whole reference: do not call `--help`, do not look for it in the sources.
- `francois sessions [--parent <id>] [--json]` lists every session; `--parent "$FRANCOIS_SESSION_ID"` lists yours.
- `francois session status <id> [--json]` gives one session: status, and whether it waits on the user.
- `francois agents --status --session <id>` lists that session's subagents (`--status` is required).
- `francois session wait <id>... [--timeout <s>] [--json]` returns when every listed session (16 at most) has settled or waits on the user.
- `francois session wait --request <requestId> [--timeout <s>]` returns when a plan is decided.
- `francois session spawn --plan -` submits a plan on stdin.
Session arguments are ids, never names; `--json` gives ids. A wait lasts 110 s by default and 540 s at most: give the Bash call a longer timeout than the wait, or run it in the background, and wait again after `timed out`. Never poll with `sleep`. Exit codes: 0 ok (a timed-out wait included), 1 Francois is not running, 2 error, 3 plan denied.
"#;

/// The plan part, common to both versions (jira-epic-cohorte FR-26a: 32, with the cap of
/// cli-companion FR-22).
pub(super) const PLAN_INTRO: &str =
    "\nA plan is a JSON ARRAY of 1 to 32 steps, not an object, in a quoted heredoc:\n";

const EXAMPLE_PLAN: &str = r#"[
  {"name": "api", "project": "<project>", "task": "<full brief>", "branch": "feat/api", "baseRef": "main"},
  {"name": "ui", "project": "<project>", "task": "<full brief>", "branch": "feat/ui", "baseRef": "feat/api", "after": [1]}
]"#;

const STEP_REFERENCE: &str = r#"
Step fields, all others are ignored:
- `name` (required): `^[a-z0-9][a-z0-9._-]{0,47}$`, unique in the plan.
- `task` (required): the session's first message, 32 KiB at most. It sees nothing of this conversation, so write everything it needs: context, files, limits, how to check, what to deliver.
- `project`: a scope project's name, never its path. Optional when the scope has one project.
- `after`: numbers (from 1) of EARLIER steps whose first turn must end before this one starts.
- `worktree`, `branch`, `baseRef`, `model` (id), `permissionMode`: only to differ from the defaults below.
A step does not see another step's work unless its `baseRef` is that step's branch.

The call prints `awaiting approval · request <requestId>` when the user decides first, or the accepted steps.
"#;

/// One scope project as the prompt names it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ScopeProject {
    pub name: String,
    pub root: String,
}

/// The goal is also the first user turn, whole. Inside an argv it is capped:
/// a 32 KiB goal would push the command line past Windows' limit and every
/// turn would fail to spawn.
pub(crate) const PROMPT_GOAL_CHARS: usize = 2_000;

fn capped_goal(goal: &str) -> String {
    let goal = goal.trim();
    if goal.chars().count() <= PROMPT_GOAL_CHARS {
        return goal.to_string();
    }
    let head: String = goal.chars().take(PROMPT_GOAL_CHARS).collect();
    format!("{head}… (shortened here; your first message carries the whole goal)")
}

fn defaults_line(d: &ChildDefaults) -> String {
    format!(
        "Defaults of a step: model {}, permission mode {}, {}, base {}.\n",
        d.model_id.as_deref().unwrap_or("the project's"),
        d.permission_mode,
        if d.worktree {
            "its own git worktree"
        } else {
            "the project's checkout"
        },
        d.base_ref
            .as_deref()
            .unwrap_or("the project's default branch"),
    )
}

/// The opening every orchestrator shares: who it is, its goal and its scope.
pub(super) fn head(config: &OrchestratorConfig, scope: &[ScopeProject], out: &mut String) {
    out.push_str(
        "You are the Orchestrator of a Francois fleet. You plan and conduct work; \
you never do it yourself. You have no file-editing tool: propose a plan, wait for it \
to be decided, then report. Never edit.\n\n",
    );
    out.push_str(&format!("Goal:\n{}\n\n", capped_goal(&config.goal)));
    out.push_str("Scope (you may read these projects; a plan may only target them):\n");
    for p in scope {
        out.push_str(&format!("- {} — {}\n", p.name, p.root));
    }
}

pub(crate) fn build(config: &OrchestratorConfig, scope: &[ScopeProject]) -> String {
    if let Some(epic) = &config.epic {
        return super::prompt_epic::build(config, epic, scope);
    }
    let mut out = String::new();
    head(config, scope, &mut out);
    let l = &config.limits;
    out.push_str(&format!(
        "\nLimits: at most {} sessions running at once, {} sessions in total, and a budget \
of {} tokens across the fleet. A plan that exceeds them is refused whole.\n",
        l.max_parallel, l.max_sessions, l.token_budget
    ));
    out.push_str(CLI_REFERENCE);
    out.push_str(PLAN_INTRO);
    out.push_str(&format!(
        "francois session spawn --plan - <<'PLAN'\n{EXAMPLE_PLAN}\nPLAN\n"
    ));
    out.push_str(STEP_REFERENCE);
    out.push_str(&defaults_line(&config.child_defaults));
    out.push_str(
        "\nRules: propose a plan, wait for the decision, then report. Never edit files in a \
repository. Never answer a child session's approval. Never merge.\n",
    );
    out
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

    #[test]
    fn names_goal_scope_limits_verbs_and_the_rule() {
        let text = build(&config(), &scope());
        assert!(text.contains("ship it"));
        assert!(text.contains("orbit — /w/orbit") && text.contains("docs — /w/docs"));
        assert!(text.contains("4 sessions running at once"));
        assert!(text.contains("8 sessions in total") && text.contains("3000000 tokens"));
        for verb in [
            "francois sessions",
            "francois agents --status",
            "francois session status",
            "francois session wait",
            "--request",
            "francois session spawn --plan - <<'PLAN'",
        ] {
            assert!(text.contains(verb), "{verb}");
        }
        assert!(text.contains("propose a plan, wait") && text.contains("Never edit"));
        assert!(text.contains("permission mode acceptEdits, its own git worktree"));
        assert!(
            text.contains("1 to 32 steps"),
            "the cap of cli-companion FR-22"
        );
        assert!(
            !text.contains("ticket"),
            "an ordinary conductor is taught session steps"
        );
    }

    /// The plan the prompt teaches is one the server accepts, and the call that
    /// carries it is one the FR-5 grammar lets through.
    #[test]
    fn the_example_plan_is_valid() {
        let steps: serde_json::Value = serde_json::from_str(EXAMPLE_PLAN).unwrap();
        let req: crate::cli::gate::SessionSpawnParams =
            serde_json::from_value(serde_json::json!({ "steps": steps })).unwrap();
        crate::cli::spawn::validate(&req).unwrap();
        assert!(crate::orchestrator::allow::is_auto_allowed(&format!(
            "francois session spawn --plan - <<'PLAN'\n{EXAMPLE_PLAN}\nPLAN"
        )));
    }

    /// It rides every turn's argv: measured, so growth is a decision.
    #[test]
    fn the_cli_reference_stays_small() {
        let fixed =
            CLI_REFERENCE.len() + PLAN_INTRO.len() + EXAMPLE_PLAN.len() + STEP_REFERENCE.len();
        assert!(fixed < 3_400, "{fixed}");
    }

    #[test]
    fn a_huge_goal_is_shortened_for_the_command_line() {
        let mut c = config();
        c.goal = "g".repeat(32 * 1024);
        let text = build(&c, &scope());
        assert!(text.len() < 7_000, "{}", text.len());
        assert!(text.contains("shortened here"));
    }
}
