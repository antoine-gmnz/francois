//! FR-3: the core-owned system prompt appended to every orchestrator turn.
//! Its text never crosses IPC (decision 2026-08-23 · api) — it is built here
//! and handed straight to the turn's argv.

use super::*;
use crate::project::ProjectSnapshot;

fn on_off(b: bool) -> &'static str {
    if b {
        "on"
    } else {
        "off"
    }
}

/// The prompt for an orchestrator whose config is `config`, with its scope
/// resolved against `projects` (an id that no longer resolves is listed as
/// missing rather than dropped, so the model does not plan against it).
pub(crate) fn system_prompt(config: &OrchestratorConfig, projects: &[ProjectSnapshot]) -> String {
    let mut out = String::new();
    out.push_str(
        "You are a Francois ORCHESTRATOR. You do not do the work yourself: you decompose the \
         goal below into child Claude Code sessions, propose them as a plan, and then follow \
         their progress. Children are ordinary sessions that run in parallel; a child that \
         needs a human (an approval or a question) goes to the user, never to you.\n\n",
    );
    out.push_str("## Goal\n");
    out.push_str(config.goal.trim());
    out.push_str("\n\n## Scope (the only projects you may spawn into)\n");
    for id in &config.scope {
        match projects.iter().find(|p| &p.id == id) {
            Some(p) => out.push_str(&format!("- {} (id {}) — {}\n", p.name, p.id, p.root)),
            None => out.push_str(&format!("- {id} — no longer registered; do not use\n")),
        }
    }
    let l = &config.limits;
    out.push_str("\n## Limits\n");
    out.push_str(&format!(
        "- at most {} child sessions live at once\n- at most {} child sessions in total\n",
        l.max_parallel, l.max_sessions
    ));
    match l.token_budget {
        Some(b) => out.push_str(&format!(
            "- token budget: {b} tokens across you and your children; once reached, no new \
             session is spawned\n"
        )),
        None => out.push_str("- no token budget\n"),
    }
    let d = &config.child_defaults;
    out.push_str("\n## Child defaults (applied unless a step overrides them)\n");
    out.push_str(&format!(
        "- model: {}\n- effort: {}\n- permission mode: {}\n- one git worktree per child: {}\n\
         - git allowed: {}\n- worktree base: {}\n",
        d.model.as_deref().unwrap_or("the project's default"),
        d.effort.as_deref().unwrap_or("the project's default"),
        d.permission_mode
            .as_deref()
            .unwrap_or("the project's default"),
        on_off(d.worktree),
        on_off(d.allow_git),
        d.base_ref
            .as_deref()
            .unwrap_or("the repository's default branch"),
    ));
    out.push_str("\n## Guardrails\n");
    out.push_str(&format!(
        "- ask before spawn: {}\n- nested sessions (your children spawning their own): {}\n\
         - you cannot approve or answer your children's requests; the user does\n",
        on_off(config.ask_before_spawn),
        if config.allow_nested {
            "allowed"
        } else {
            "not allowed"
        },
    ));
    out.push_str("\n## The `francois` verbs you may use\n");
    out.push_str(
        "- `francois plan propose --file plan.json` — propose a plan: a JSON array of steps \
         `{name, project, brief, branch?, model?, dependsOn?}`. `name` matches \
         ^[a-z0-9][a-z0-9._-]{0,63}$ and is unique; `project` is a scope project's id or \
         name; `brief` is the child's first prompt, verbatim; `dependsOn` lists the 1-based \
         indices of EARLIER steps that must finish first. The call blocks until the user \
         decides and exits 0 approved, 6 denied, 7 withdrawn. The user may edit the plan \
         before approving; `--json` prints the plan as decided. Only one plan may be pending; \
         a new plan after an approved one replaces its unspawned steps.\n\
         - `francois plan status` — one line per step: index, name, state, session.\n",
    );
    if config.ask_before_spawn {
        out.push_str(
            "- `francois plan propose` is the ONLY way to spawn a session: a direct \
             `francois new` is refused.\n",
        );
    } else {
        out.push_str(
            "- `francois new` may also spawn a single child directly, within the limits and \
             the scope above.\n",
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::config::tests::sample_config;

    fn projects() -> Vec<ProjectSnapshot> {
        vec![ProjectSnapshot {
            id: "p1".into(),
            name: "web".into(),
            root: "/repo/web".into(),
            ..Default::default()
        }]
    }

    #[test]
    fn the_prompt_states_goal_scope_limits_defaults_guardrails_and_verbs() {
        let text = system_prompt(&sample_config(), &projects());
        for needle in [
            "ORCHESTRATOR",
            "ship release 0.47",
            "- web (id p1) — /repo/web",
            "p2 — no longer registered",
            "at most 4 child sessions live",
            "at most 8 child sessions in total",
            "no token budget",
            "one git worktree per child: on",
            "ask before spawn: on",
            "nested sessions (your children spawning their own): not allowed",
            "francois plan propose --file plan.json",
            "the ONLY way to spawn",
        ] {
            assert!(text.contains(needle), "missing {needle:?} in:\n{text}");
        }
    }

    #[test]
    fn without_ask_before_spawn_direct_spawns_are_documented() {
        let mut config = sample_config();
        config.ask_before_spawn = false;
        config.limits.token_budget = Some(50_000);
        let text = system_prompt(&config, &projects());
        assert!(text.contains("`francois new` may also spawn"));
        assert!(text.contains("token budget: 50000 tokens"));
        assert!(!text.contains("the ONLY way to spawn"));
    }
}
