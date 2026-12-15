//! An app started by npm (`npm run dev:app`, or the installed app launched
//! from an npm script) inherits npm's whole configuration as `npm_config_*`,
//! the running script as `npm_lifecycle_*` / `npm_package_*`, and a PATH with
//! Francois's own `node_modules/.bin` in front. Every child would inherit them
//! too — cohorte, claude, session shells, hooks, gh — and an `npm ci` run by
//! one of them reads `npm_config_allow_scripts` as the `--allow-scripts` flag
//! and refuses (`EALLOWSCRIPTS`). So `main` drops them from this process's own
//! environment before anything is spawned, the way `caller_identity` does.

use std::ffi::OsString;

/// Prefixes and names npm sets for the scripts it runs.
const PREFIXES: [&str; 3] = ["npm_config_", "npm_lifecycle_", "npm_package_"];
const NAMES: [&str; 5] = [
    "npm_execpath",
    "npm_node_execpath",
    "npm_command",
    "INIT_CWD",
    "NODE",
];

/// Was this process started by an npm script?
pub fn launched_by_npm(vars: &[(String, String)]) -> bool {
    vars.iter()
        .any(|(k, _)| k == "npm_lifecycle_event" || k == "npm_execpath")
}

/// The variables to remove (only when npm launched us: `NODE` alone is not npm's).
pub fn npm_vars(vars: &[(String, String)]) -> Vec<String> {
    if !launched_by_npm(vars) {
        return Vec::new();
    }
    vars.iter()
        .map(|(k, _)| k)
        .filter(|k| {
            let lower = k.to_ascii_lowercase();
            PREFIXES.iter().any(|p| lower.starts_with(p)) || NAMES.contains(&k.as_str())
        })
        .cloned()
        .collect()
}

/// PATH without the entries npm prepends for a script: every
/// `…/node_modules/.bin` and npm's `node-gyp-bin`. The user's own entries keep
/// their order. `None` when nothing changes.
pub fn path_without_npm(path: &str, sep: char) -> Option<String> {
    let kept: Vec<&str> = path
        .split(sep)
        .filter(|e| {
            let e = e.trim_end_matches(['/', '\\']);
            !(e.ends_with("node_modules/.bin")
                || e.ends_with("node_modules\\.bin")
                || e.ends_with("node-gyp-bin"))
        })
        .collect();
    let out = kept.join(&sep.to_string());
    (out != path).then_some(out)
}

/// Called first thing in `main`, while the process is still single-threaded.
pub fn scrub_inherited() {
    let vars: Vec<(String, String)> = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().unwrap_or_default())))
        .collect();
    if !launched_by_npm(&vars) {
        return;
    }
    let sep = if cfg!(windows) { ';' } else { ':' };
    let path = std::env::var_os("PATH").map(OsString::into_string);
    for k in npm_vars(&vars) {
        std::env::remove_var(k);
    }
    if let Some(Ok(path)) = path {
        if let Some(clean) = path_without_npm(&path, sep) {
            std::env::set_var("PATH", clean);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    const NPM: &[(&str, &str)] = &[
        ("npm_lifecycle_event", "dev:app"),
        ("npm_lifecycle_script", "tauri dev"),
        ("npm_config_allow_scripts", "true"),
        ("npm_config_registry", "https://registry.npmjs.org/"),
        ("npm_package_name", "francois"),
        ("npm_execpath", "/opt/npm/bin/npm-cli.js"),
        ("npm_node_execpath", "/opt/node/bin/node"),
        ("npm_command", "run-script"),
        ("INIT_CWD", "/Users/me/francois"),
        ("NODE", "/opt/node/bin/node"),
        ("HOME", "/Users/me"),
        ("CLAUDE_CONFIG_DIR", "/Users/me/.claude-perso"),
        ("NPM_TOKEN_NOT_NPMS", "kept"),
    ];

    #[test]
    fn every_npm_variable_goes_and_nothing_else() {
        let mut got = npm_vars(&v(NPM));
        got.sort();
        let mut want: Vec<String> = NPM[..10].iter().map(|(k, _)| k.to_string()).collect();
        want.sort();
        assert_eq!(got, want);
    }

    #[test]
    fn nothing_is_touched_when_npm_did_not_launch_us() {
        let plain = v(&[
            ("NODE", "/opt/node/bin/node"),
            ("npm_config_cache", "/x"),
            ("HOME", "/h"),
        ]);
        assert!(!launched_by_npm(&plain));
        assert!(npm_vars(&plain).is_empty());
    }

    #[test]
    fn path_loses_npm_bins_and_keeps_the_users_order() {
        let p = "/Users/me/francois/node_modules/.bin:/Users/me/node_modules/.bin:/opt/npm/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin:/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin";
        assert_eq!(
            path_without_npm(p, ':').as_deref(),
            Some("/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin")
        );
        assert_eq!(path_without_npm("/usr/bin:/bin", ':'), None);
        assert_eq!(
            path_without_npm(r"C:\f\node_modules\.bin;C:\Windows", ';').as_deref(),
            Some(r"C:\Windows")
        );
    }

    /// The child really sees none of them: run the scrub's rules over a real
    /// spawn (through the facade) whose environment carries npm's variables.
    #[test]
    fn a_child_spawned_after_the_scrub_sees_no_npm_variable() {
        let Some(sh) = crate::process_util::resolve_program("sh") else {
            return;
        };
        let env = v(NPM);
        let drop = npm_vars(&env);
        let kept: Vec<_> = env
            .iter()
            .filter(|(k, _)| !drop.contains(k))
            .cloned()
            .collect();
        let out = crate::process_util::spawn(sh)
            .args(["-c", "env"])
            .configure(|c| {
                c.env_clear();
                c.env("PATH", "/usr/bin:/bin");
                c.envs(kept.iter().map(|(k, v)| (k, v)));
            })
            .output()
            .expect("sh runs");
        let text = String::from_utf8_lossy(&out.stdout);
        for k in &drop {
            assert!(!text.contains(&format!("{k}=")), "{k} leaked: {text}");
        }
        assert!(text.contains("NPM_TOKEN_NOT_NPMS=kept"), "{text}");
        assert!(!text.contains("INIT_CWD"), "{text}");
        assert!(
            text.contains("CLAUDE_CONFIG_DIR=/Users/me/.claude-perso"),
            "{text}"
        );
    }
}
