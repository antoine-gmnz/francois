//! cohorte-native-v4 FR-4 / FR-5: is this a Cohorte 4 project, and can we drive it?
//!
//! A directory is a Cohorte root iff it holds `PIPELINE.md` **and**
//! `.claude/pipeline.json` — Cohorte's own test (`lib/registry.js` is laxer, but
//! `cohorte sync` writes both, and a repo with only one is half-set-up). Only
//! those two paths are ever looked at, and only with `metadata` — never opened
//! (FR-6).

use super::{CliInfo, DetectState, Detection, SUPPORTED_RANGE};
use crate::ipc::{AppError, ErrorCode};
use crate::{process_util, wsl};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub enum CliProbe {
    Missing,
    /// `version` is the first semver token of `cohorte version`, or "unknown".
    Found {
        version: String,
        path: String,
    },
}

/// `(major, minor, patch)` of the first `N.N.N` token in `text`.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    text.split_whitespace().find_map(|tok| {
        let tok = tok.trim_start_matches('v');
        let core = tok.split(['-', '+']).next()?;
        let mut it = core.split('.');
        let (a, b, c) = (it.next()?, it.next()?, it.next()?);
        if it.next().is_some() {
            return None;
        }
        Some((a.parse().ok()?, b.parse().ok()?, c.parse().ok()?))
    })
}

/// `>=1.0.0 <2.0.0` (FR-5): `@plica/cohorte`. The old `cohorte` package (2.x to 4.3) is a higher
/// number and an older tool, so this is a range, never a minimum.
pub fn in_supported_range(v: (u64, u64, u64)) -> bool {
    ((1, 0, 0)..(2, 0, 0)).contains(&v)
}

/// The probe cache key for `root` (FR-5 "cached per process", §7): every
/// native root shares one `cohorte`; each WSL distro has its own.
pub fn probe_key(root: &str) -> String {
    wsl::wsl_unc_to_linux(root)
        .map(|(distro, _)| format!("wsl:{distro}"))
        .unwrap_or_default()
}

/// Spawn `cohorte version` (5 s) where `root`'s spawns run — natively, or in
/// the root's WSL distro (§7), so a distro-only install is found and its own
/// version checked.
pub fn probe_cli_for(root: &str) -> CliProbe {
    let plan = super::cli::Plan::version_for(root);
    let path = match wsl::wsl_unc_to_linux(root) {
        // No extra spawn to locate it: the distro's login-shell PATH did.
        Some((distro, _)) => format!("{} (WSL: {distro})", super::cli::BIN),
        None => match super::cli::program() {
            Ok(p) => p.to_string_lossy().into_owned(),
            Err(_) => return CliProbe::Missing,
        },
    };
    classify_probe(super::cli::run(&plan), path)
}

/// Anything that is not a clean run with a parseable version is
/// `Found { version: "unknown" }` — present, but not a build we can vouch for
/// — unless the binary is not there at all (`COHORTE_CLI_MISSING`, which a WSL
/// distro reports as exit 127).
fn classify_probe(run: Result<super::cli::Output, AppError>, path: String) -> CliProbe {
    match run {
        Ok(out) if out.exit == 0 => {
            let version = parse_version(&out.stdout)
                .map(|(a, b, c)| format!("{a}.{b}.{c}"))
                .unwrap_or_else(|| "unknown".into());
            CliProbe::Found { version, path }
        }
        Err(e) if e.code == ErrorCode::CohorteCliMissing => CliProbe::Missing,
        Ok(_) | Err(_) => CliProbe::Found {
            version: "unknown".into(),
            path,
        },
    }
}

fn is_cohorte_root(dir: &Path) -> bool {
    dir.join("PIPELINE.md").is_file() && dir.join(".claude").join("pipeline.json").is_file()
}

/// The nearest ancestor of `start` (itself included) that is a Cohorte root.
fn walk_up(start: &Path) -> Option<PathBuf> {
    start
        .ancestors()
        .find(|d| is_cohorte_root(d))
        .map(Path::to_path_buf)
}

/// The main checkout of the repo `start` is in, when `start` is in a *linked*
/// worktree of it. `None` for a plain checkout or outside git.
fn main_checkout_of(start: &Path) -> Option<PathBuf> {
    let run = process_util::spawn("git")
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
            "--show-toplevel",
        ])
        .current_dir(start)
        .run_bounded(Duration::from_secs(5), 64 * 1024);
    if run.spawn_failed || run.timed_out || !run.status.is_some_and(|s| s.success()) {
        return None;
    }
    let out = String::from_utf8_lossy(&run.stdout);
    let mut lines = out.lines();
    let common: PathBuf = Path::new(lines.next()?.trim()).components().collect();
    let top: PathBuf = Path::new(lines.next()?.trim()).components().collect();
    if common.file_name()? != ".git" {
        return None;
    }
    let main = common.parent()?.to_path_buf();
    // A plain checkout is its own main checkout: nothing to redirect to.
    (main != top).then_some(main)
}

/// `(root, via_worktree)`.
///
/// Worktree first (FR-4, decision 2026-12-03): the nearest root walking up from
/// `start` wins — a linked worktree carrying `PIPELINE.md` +
/// `.claude/pipeline.json` is its own root. Only when the worktree does not
/// qualify is the main checkout the root, with `via_worktree` — whether it was
/// reached through git (a sibling worktree) or by plain ancestry (a worktree
/// nested under the main checkout, e.g. Cohorte's `.worktrees/`).
pub fn resolve_root(start: &Path) -> Option<(PathBuf, bool)> {
    let own = walk_up(start);
    let main = main_checkout_of(start).filter(|m| is_cohorte_root(m));
    match (own, main) {
        (Some(own), Some(main)) => {
            let via = same_dir(&own, &main);
            Some((own, via))
        }
        (Some(own), None) => Some((own, false)),
        (None, main) => main.map(|m| (m, true)),
    }
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// FR-4 + FR-5 folded into the contract's `CohorteDetection`. `probe` is asked
/// for the CLI of the resolved root only — a directory that is no Cohorte root
/// costs no spawn.
pub fn detect(start_dir: &str, probe: impl FnOnce(&str) -> CliProbe) -> Detection {
    let none = Detection {
        state: DetectState::NotDetected,
        root: None,
        via_worktree: None,
        cli: None,
        supported_range: SUPPORTED_RANGE,
    };
    let Some((root, via)) = resolve_root(Path::new(start_dir)) else {
        return none;
    };
    let root = root.to_string_lossy().into_owned();
    let probe = probe(&root);
    let root = Some(root);
    let via_worktree = via.then_some(true);
    match &probe {
        CliProbe::Missing => Detection {
            state: DetectState::CliMissing,
            root,
            via_worktree,
            ..none
        },
        CliProbe::Found { version, path } => {
            let ok = parse_version(version).is_some_and(in_supported_range);
            Detection {
                state: if ok {
                    DetectState::Detected
                } else {
                    DetectState::CliIncompatible
                },
                root,
                via_worktree,
                cli: Some(CliInfo {
                    version: version.clone(),
                    path: path.clone(),
                }),
                ..none
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Tmp {
            let d = std::env::temp_dir().join(format!("francois-cohorte-{}", crate::ids::uuid()));
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }
        fn mark(&self, rel: &str) {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        fn root_marked(&self) {
            self.mark("PIPELINE.md");
            self.mark(".claude/pipeline.json");
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn git(dir: &Path, args: &[&str]) -> bool {
        process_util::spawn("git")
            .args([
                "-c",
                "user.email=t@t",
                "-c",
                "user.name=t",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .current_dir(dir)
            .run_bounded(Duration::from_secs(30), 1 << 20)
            .status
            .is_some_and(|s| s.success())
    }

    fn found(v: &str) -> CliProbe {
        CliProbe::Found {
            version: v.into(),
            path: "/bin/cohorte".into(),
        }
    }

    #[test]
    fn versions_parse_and_the_range_is_1_x() {
        assert_eq!(parse_version("1.0.1\n"), Some((1, 0, 1)));
        assert_eq!(parse_version("cohorte v1.3.1-beta.1"), Some((1, 3, 1)));
        assert_eq!(parse_version("nope"), None);
        assert!(in_supported_range((1, 0, 0)));
        assert!(in_supported_range((1, 99, 3)));
        assert!(!in_supported_range((0, 9, 9)));
        assert!(!in_supported_range((2, 0, 0)));
        // the old package: higher numbers, and commands that are gone
        assert!(!in_supported_range((4, 2, 0)));
        assert!(!in_supported_range((4, 3, 0)));
    }

    #[test]
    fn the_cli_is_probed_for_the_resolved_root_only() {
        let t = Tmp::new();
        let mut asked = None;
        let d = detect(t.0.to_str().unwrap(), |r| {
            asked = Some(r.to_string());
            found("1.0.1")
        });
        assert_eq!(d.state, DetectState::NotDetected);
        assert_eq!(asked, None, "no root, no spawn");
        t.root_marked();
        let sub = t.0.join("a");
        std::fs::create_dir_all(&sub).unwrap();
        detect(sub.to_str().unwrap(), |r| {
            asked = Some(r.to_string());
            found("1.0.1")
        });
        assert_eq!(asked.as_deref(), t.0.to_str());
    }

    #[test]
    fn native_roots_share_a_probe_and_each_distro_has_its_own() {
        assert_eq!(probe_key("/a"), probe_key("/b"));
        let ubuntu = probe_key(r"\\wsl$\Ubuntu\home\u\api");
        assert_eq!(ubuntu, "wsl:Ubuntu");
        assert_ne!(ubuntu, probe_key("/a"));
        assert_ne!(ubuntu, probe_key(r"\\wsl$\Debian\home\u"));
    }

    fn output(exit: i32, stdout: &str) -> super::super::cli::Output {
        super::super::cli::Output {
            exit,
            stdout: stdout.into(),
            stderr: String::new(),
        }
    }

    #[test]
    fn a_distro_without_cohorte_probes_as_missing_not_incompatible() {
        let p = "cohorte (WSL: Ubuntu)".to_string();
        // exit 127 under WSL is CLI_MISSING (cli::run_program) …
        let missing = AppError::new(ErrorCode::CohorteCliMissing, "x");
        assert_eq!(classify_probe(Err(missing), p.clone()), CliProbe::Missing);
        // … which detection reads as cli-missing, never cli-incompatible.
        let t = Tmp::new();
        t.root_marked();
        let d = detect(t.0.to_str().unwrap(), |_| {
            classify_probe(
                Err(AppError::new(ErrorCode::CohorteCliMissing, "x")),
                p.clone(),
            )
        });
        assert_eq!(d.state, DetectState::CliMissing);
        // other failures stay "present, unknown version"
        let timeout = AppError::new(ErrorCode::CohorteCliTimeout, "x");
        assert_eq!(
            classify_probe(Err(timeout), p.clone()),
            CliProbe::Found {
                version: "unknown".into(),
                path: p.clone()
            }
        );
        assert_eq!(
            classify_probe(Ok(output(0, "cohorte 1.0.1\n")), p.clone()),
            CliProbe::Found {
                version: "1.0.1".into(),
                path: p
            }
        );
    }

    #[test]
    fn both_markers_make_a_root_and_one_alone_does_not() {
        let t = Tmp::new();
        t.mark("PIPELINE.md");
        let d = detect(t.0.to_str().unwrap(), |_| found("1.0.1"));
        assert_eq!(d.state, DetectState::NotDetected);
        assert!(d.root.is_none());
        t.mark(".claude/pipeline.json");
        let d = detect(t.0.to_str().unwrap(), |_| found("1.0.1"));
        assert_eq!(d.state, DetectState::Detected);
        assert_eq!(d.root.as_deref(), t.0.to_str());
        assert_eq!(d.cli.unwrap().version, "1.0.1");
        assert_eq!(d.supported_range, ">=1.0.0 <2.0.0");
    }

    #[test]
    fn the_walk_goes_up_from_a_subdirectory() {
        let t = Tmp::new();
        t.root_marked();
        let sub = t.0.join("a").join("b");
        std::fs::create_dir_all(&sub).unwrap();
        let d = detect(sub.to_str().unwrap(), |_| found("1.0.1"));
        assert_eq!(d.root.as_deref(), t.0.to_str());
    }

    #[test]
    fn every_cli_state_maps_with_its_root() {
        let t = Tmp::new();
        t.root_marked();
        let s = t.0.to_str().unwrap();
        assert_eq!(
            detect(s, |_| CliProbe::Missing).state,
            DetectState::CliMissing
        );
        assert!(detect(s, |_| CliProbe::Missing).root.is_some());
        for v in ["3.0.0", "5.0.0", "unknown"] {
            let d = detect(s, |_| found(v));
            assert_eq!(d.state, DetectState::CliIncompatible, "{v}");
            assert_eq!(d.cli.unwrap().version, v);
        }
    }

    /// A main checkout + a linked worktree `wt` on branch `feat`. `commit_markers`
    /// puts the two markers in the commit (so the worktree carries them too);
    /// otherwise they are left untracked in the main checkout only.
    fn repo_with_worktree(t: &Tmp, commit_markers: bool) -> Option<(PathBuf, PathBuf)> {
        let main = t.0.join("main");
        std::fs::create_dir_all(&main).unwrap();
        if !git(&main, &["init", "-q", "-b", "main"]) {
            return None; // no git on this box
        }
        std::fs::write(main.join("README"), "x").unwrap();
        let mark = |dir: &Path| {
            std::fs::write(dir.join("PIPELINE.md"), "x").unwrap();
            std::fs::create_dir_all(dir.join(".claude")).unwrap();
            std::fs::write(dir.join(".claude/pipeline.json"), "{}").unwrap();
        };
        if commit_markers {
            mark(&main);
        }
        assert!(git(&main, &["add", "-A"]));
        assert!(git(&main, &["commit", "-q", "-m", "init"]));
        let wt = t.0.join("wt");
        assert!(git(
            &main,
            &["worktree", "add", "-q", wt.to_str().unwrap(), "-b", "feat"]
        ));
        if !commit_markers {
            mark(&main);
        }
        Some((main, wt))
    }

    #[test]
    fn a_linked_worktree_carrying_the_markers_is_its_own_root() {
        let t = Tmp::new();
        let Some((main, wt)) = repo_with_worktree(&t, true) else {
            return;
        };
        let (root, via) = resolve_root(&wt).expect("detected");
        assert!(!via, "the worktree's own root wins");
        assert_eq!(root, wt);
        let (root, via) = resolve_root(&main).expect("detected");
        assert!(!via);
        assert_eq!(root, main);
    }

    #[test]
    fn a_marker_less_worktree_nested_in_the_main_checkout_is_via_worktree() {
        let t = Tmp::new();
        let main = t.0.join("main");
        std::fs::create_dir_all(&main).unwrap();
        if !git(&main, &["init", "-q", "-b", "main"]) {
            return;
        }
        std::fs::write(main.join("README"), "x").unwrap();
        assert!(git(&main, &["add", "-A"]));
        assert!(git(&main, &["commit", "-q", "-m", "init"]));
        let wt = main.join(".worktrees").join("feat");
        assert!(git(
            &main,
            &["worktree", "add", "-q", wt.to_str().unwrap(), "-b", "feat"]
        ));
        std::fs::write(main.join("PIPELINE.md"), "x").unwrap();
        std::fs::create_dir_all(main.join(".claude")).unwrap();
        std::fs::write(main.join(".claude/pipeline.json"), "{}").unwrap();
        let (root, via) = resolve_root(&wt).expect("detected");
        assert!(via, "reached through the worktree");
        assert!(same_dir(&root, &main));
    }

    #[test]
    fn a_worktree_without_the_markers_falls_back_to_the_main_checkout() {
        let t = Tmp::new();
        let Some((main, wt)) = repo_with_worktree(&t, false) else {
            return;
        };
        assert!(
            !wt.join("PIPELINE.md").exists(),
            "untracked markers stay in main"
        );
        let (root, via) = resolve_root(&wt).expect("detected");
        assert!(via, "reached through the worktree");
        assert_eq!(root.canonicalize().unwrap(), main.canonicalize().unwrap());
        let d = detect(wt.to_str().unwrap(), |_| found("1.0.1"));
        assert_eq!(d.via_worktree, Some(true));
    }
}
