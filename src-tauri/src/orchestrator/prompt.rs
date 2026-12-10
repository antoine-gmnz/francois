//! orchestrator FR-4: the text appended to every orchestrator turn.
//!
//! Core-only: built at argv time (`turn::extra_args`) and never stored, so no
//! IPC payload, event or persisted file can carry it.

use super::OrchestratorConfig;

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

pub(crate) fn build(config: &OrchestratorConfig, scope: &[ScopeProject]) -> String {
    let mut out = String::new();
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
    let l = &config.limits;
    out.push_str(&format!(
        "\nLimits: at most {} sessions running at once, {} sessions in total, and a budget \
of {} tokens across the fleet. A plan that exceeds them is refused whole.\n",
        l.max_parallel, l.max_sessions, l.token_budget
    ));
    out.push_str(
        "\nYou drive the fleet through the `francois` CLI, in Bash:\n\
- `francois version`\n\
- `francois sessions`\n\
- `francois agents`\n\
- `francois session status <id>`\n\
- `francois session wait <id>`\n\
- `francois session spawn --plan -` — submit a plan on stdin as a quoted heredoc:\n\
  francois session spawn --plan - <<'PLAN'\n  <the plan, JSON>\n  PLAN\n\n\
Rules: propose a plan, wait for the decision, then report. Never edit files. \
Never answer a child session's approval. Never merge.\n",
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
            "francois version",
            "francois sessions",
            "francois agents",
            "francois session status",
            "francois session wait",
            "francois session spawn --plan - <<'PLAN'",
        ] {
            assert!(text.contains(verb), "{verb}");
        }
        assert!(text.contains("propose a plan, wait") && text.contains("Never edit"));
    }

    #[test]
    fn a_huge_goal_is_shortened_for_the_command_line() {
        let mut c = config();
        c.goal = "g".repeat(32 * 1024);
        let text = build(&c, &scope());
        assert!(text.len() < 6_000, "{}", text.len());
        assert!(text.contains("shortened here"));
    }
}
