//! cohorte-lisible CL-8 (FRAN-83): where a feature's spec is, and the drive log
//! as a path this host can open.
//!
//! The spec comes from the status document when Cohorte names one
//! (`feature.spec` / `feature.specPath`), otherwise from Cohorte's convention:
//! `specs/<ticket>.md` in the feature's worktree (the project root when it has
//! none). Either way the path is only kept when it is an existing file inside
//! the project root or inside a **linked worktree of that same repository** —
//! Cohorte's worktrees are siblings of the root (`/repo` → `/repo-add-login`),
//! so "inside the root" alone would hide every spec, and trusting whatever
//! `worktree` a document says would let it point anywhere.
//!
//! A WSL project's root is a `\\wsl.localhost\<distro>\…` path while Cohorte,
//! running inside the distro, writes Linux paths; [`host_path`] maps one onto
//! the other with the root's own UNC prefix (no `wsl.exe` spawn).

use super::{Feature, FeatureState};
use crate::wsl::wsl_unc_to_linux;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// `\\wsl.localhost\Ubuntu\home\u\app` → `\\wsl.localhost\Ubuntu`.
fn unc_prefix(root: &str) -> Option<String> {
    let n = root.replace('/', "\\");
    let mut parts = n.trim_start_matches('\\').split('\\');
    let (host, distro) = (parts.next()?, parts.next()?);
    (!host.is_empty() && !distro.is_empty()).then(|| format!("\\\\{host}\\{distro}"))
}

/// A path Cohorte wrote, as this host reaches it. A Linux path under a WSL
/// root goes through the root's UNC prefix; any other absolute path is kept;
/// a relative one is `None` (the caller decides what it is relative to).
pub(super) fn host_path(root: &str, p: &str) -> Option<PathBuf> {
    let p = p.trim();
    if p.is_empty() {
        return None;
    }
    if p.starts_with('/') && wsl_unc_to_linux(root).is_some() {
        let prefix = unc_prefix(root)?;
        return Some(PathBuf::from(format!("{prefix}{}", p.replace('/', "\\"))));
    }
    let path = PathBuf::from(p);
    path.is_absolute().then_some(path)
}

/// The wire form: no `\\?\` verbatim prefix, then `fs_util::norm_path`.
pub(super) fn wire(p: &Path) -> String {
    let s = p.to_string_lossy();
    let plain = if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.into_owned()
    };
    crate::fs_util::norm_path(&plain)
}

/// `gitdir: <path>` of a `.git` file, resolved against `dir`.
fn gitdir_of(root: &str, dir: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(dir.join(".git")).ok()?;
    let raw = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    host_path(root, raw).or_else(|| Some(dir.join(raw)))
}

/// The repository's common git dir for a checkout (main or linked).
fn common_dir(root: &str, checkout: &Path) -> Option<PathBuf> {
    let dot_git = checkout.join(".git");
    if dot_git.is_dir() {
        return dot_git.canonicalize().ok();
    }
    let gitdir = gitdir_of(root, checkout)?.canonicalize().ok()?;
    let common = match std::fs::read_to_string(gitdir.join("commondir")) {
        Ok(rel) => gitdir.join(rel.trim()),
        Err(_) => gitdir.parent()?.parent()?.to_path_buf(),
    };
    common.canonicalize().ok()
}

/// `worktree` (canonical) is the root itself or a linked worktree of the same repository.
fn is_worktree_of(root: &str, root_c: &Path, worktree: &Path) -> bool {
    if worktree == root_c {
        return true;
    }
    let (Some(common), Some(gitdir)) = (
        common_dir(root, root_c),
        gitdir_of(root, worktree).and_then(|g| g.canonicalize().ok()),
    ) else {
        return false;
    };
    gitdir.starts_with(common.join("worktrees"))
}

/// A ticket id usable as a file name: no separators, no `..`, nothing empty.
pub(super) fn safe_name(id: &str) -> bool {
    !id.is_empty()
        && !id.contains(['/', '\\', ':', '\0'])
        && Path::new(id)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

fn is_git_internal(p: &Path) -> bool {
    p.components()
        .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
}

/// CL-8: the spec of a feature, or `None` (unknown, missing, or outside the
/// project root and its worktree).
pub(super) fn resolve_spec(
    root: &str,
    worktree: Option<&str>,
    ticket_id: &str,
    declared: Option<&str>,
) -> Option<String> {
    let root_c = Path::new(root).canonicalize().ok()?;
    let wt_c = worktree
        .and_then(|w| host_path(root, w))
        .and_then(|w| w.canonicalize().ok())
        .filter(|w| is_worktree_of(root, &root_c, w));
    let base = wt_c.clone().unwrap_or_else(|| root_c.clone());
    let candidate = match declared.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => match host_path(root, d) {
            Some(abs) => abs,
            None if !Path::new(d).has_root() => base.join(d),
            None => return None,
        },
        None if safe_name(ticket_id) => base.join("specs").join(format!("{ticket_id}.md")),
        None => return None,
    };
    let c = candidate.canonicalize().ok().filter(|c| c.is_file())?;
    let inside = |b: &PathBuf| c.strip_prefix(b).is_ok_and(|rel| !is_git_internal(rel));
    (inside(&root_c) || wt_c.as_ref().is_some_and(inside)).then(|| wire(&c))
}

/// Set `feature.spec` from its kept declaration (CL-8). Called wherever a state
/// for `root` is produced, so a list-derived state never drops a status-derived spec.
pub(super) fn fill_spec(root: &str, feature: &mut Feature) {
    feature.spec = resolve_spec(
        root,
        feature.worktree.as_deref(),
        &feature.ticket_id,
        feature.spec_declared.as_deref(),
    );
}

pub(super) fn fill_state(root: &str, state: &mut FeatureState) {
    fill_spec(root, &mut state.feature);
}

/// The spec of every feature of a `ticket list` document, keyed by ticket id —
/// resolved off the state lock (`poller::fetch_list`), since each one stats the disk.
pub(super) fn list_specs(
    root: &str,
    features: &[(String, serde_json::Value)],
) -> HashMap<String, String> {
    features
        .iter()
        .filter_map(|(id, raw)| {
            let mut f = super::documents::parse_feature(raw).ok()?;
            fill_spec(root, &mut f);
            Some((id.clone(), f.spec?))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::testutil::{git, TempDir};

    fn write(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    /// `<tmp>/app` (a repo with one commit) and `<tmp>/app-feat` (its linked worktree).
    fn repo_with_worktree(tmp: &TempDir) -> (PathBuf, PathBuf) {
        let root = tmp.path().join("app");
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q"]);
        write(&root.join("README.md"), "x");
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "init"]);
        let wt = tmp.path().join("app-feat");
        git(&root, &["worktree", "add", "-q", &s(&wt)]);
        (root, wt)
    }

    fn canon_wire(p: &Path) -> String {
        wire(&p.canonicalize().unwrap())
    }

    #[test]
    fn the_spec_is_deduced_in_the_linked_worktree() {
        let tmp = TempDir::new();
        let (root, wt) = repo_with_worktree(&tmp);
        let spec = wt.join("specs").join("add-login.md");
        write(&spec, "# spec");
        let got = resolve_spec(&s(&root), Some(&s(&wt)), "add-login", None);
        assert_eq!(got, Some(canon_wire(&spec)));
        assert!(!got.unwrap().contains('\\'));
    }

    #[test]
    fn without_a_worktree_the_spec_is_looked_up_under_the_root() {
        let tmp = TempDir::new();
        let (root, _) = repo_with_worktree(&tmp);
        let spec = root.join("specs").join("t1.md");
        write(&spec, "# spec");
        assert_eq!(
            resolve_spec(&s(&root), None, "t1", None),
            Some(canon_wire(&spec))
        );
    }

    #[test]
    fn a_list_document_s_specs_are_resolved_per_ticket() {
        let tmp = TempDir::new();
        let (root, wt) = repo_with_worktree(&tmp);
        let spec = wt.join("specs").join("add-login.md");
        write(&spec, "# spec");
        let features = vec![
            (
                "add-login".to_string(),
                serde_json::json!({"id":"add-login","phase":"autopilot","worktree":s(&wt)}),
            ),
            (
                "other".to_string(),
                serde_json::json!({"id":"other","phase":"framing","worktree":s(&wt)}),
            ),
        ];
        let specs = list_specs(&s(&root), &features);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs["add-login"], canon_wire(&spec));
    }

    #[test]
    fn no_known_spec_is_none() {
        let tmp = TempDir::new();
        let (root, wt) = repo_with_worktree(&tmp);
        assert_eq!(resolve_spec(&s(&root), Some(&s(&wt)), "nope", None), None);
        // A directory named like the spec is not a spec.
        std::fs::create_dir_all(wt.join("specs").join("dir.md")).unwrap();
        assert_eq!(resolve_spec(&s(&root), Some(&s(&wt)), "dir", None), None);
        // A root that does not exist resolves nothing.
        assert_eq!(
            resolve_spec(&s(&tmp.path().join("gone")), None, "t", None),
            None
        );
    }

    #[test]
    fn a_declared_path_outside_the_root_and_its_worktree_is_refused() {
        let tmp = TempDir::new();
        let (root, wt) = repo_with_worktree(&tmp);
        let outside = tmp.path().join("elsewhere").join("spec.md");
        write(&outside, "x");
        let r = s(&root);
        assert_eq!(
            resolve_spec(&r, Some(&s(&wt)), "t", Some(&s(&outside))),
            None
        );
        // Traversal out of the worktree, relative or through the ticket id.
        assert_eq!(
            resolve_spec(&r, Some(&s(&wt)), "t", Some("../elsewhere/spec.md")),
            None
        );
        assert_eq!(
            resolve_spec(&r, Some(&s(&wt)), "../elsewhere/spec", None),
            None
        );
        // Git internals are never a spec.
        assert_eq!(resolve_spec(&r, None, "t", Some(".git/HEAD")), None);
    }

    #[test]
    fn a_declared_path_inside_the_worktree_is_kept_absolute_or_relative() {
        let tmp = TempDir::new();
        let (root, wt) = repo_with_worktree(&tmp);
        let spec = wt.join("docs").join("plan.md");
        write(&spec, "x");
        let (r, w) = (s(&root), s(&wt));
        let want = Some(canon_wire(&spec));
        assert_eq!(resolve_spec(&r, Some(&w), "t", Some(&s(&spec))), want);
        assert_eq!(resolve_spec(&r, Some(&w), "t", Some("docs/plan.md")), want);
    }

    #[test]
    fn a_worktree_that_is_not_one_of_the_repository_s_is_not_a_root() {
        let tmp = TempDir::new();
        let (root, _) = repo_with_worktree(&tmp);
        // A plain sibling directory, and another repository's checkout.
        let stray = tmp.path().join("stray");
        write(&stray.join("specs").join("t.md"), "x");
        assert_eq!(resolve_spec(&s(&root), Some(&s(&stray)), "t", None), None);
        let other = tmp.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        git(&other, &["init", "-q"]);
        write(&other.join("specs").join("t.md"), "x");
        assert_eq!(resolve_spec(&s(&root), Some(&s(&other)), "t", None), None);
    }

    #[test]
    fn a_wsl_root_maps_cohorte_s_linux_paths_through_its_own_unc_prefix() {
        let root = r"\\wsl.localhost\Ubuntu\home\u\app";
        assert_eq!(
            host_path(root, "/home/u/app-feat/specs/t.md"),
            Some(PathBuf::from(
                r"\\wsl.localhost\Ubuntu\home\u\app-feat\specs\t.md"
            ))
        );
        assert_eq!(
            host_path("//wsl$/Debian/srv/app", "/srv/x"),
            Some(PathBuf::from(r"\\wsl$\Debian\srv\x"))
        );
        assert_eq!(host_path(root, "specs/t.md"), None);
        assert_eq!(host_path(root, "  "), None);
    }

    #[test]
    fn a_non_wsl_root_keeps_absolute_paths_and_refuses_relative_ones() {
        let tmp = TempDir::new();
        let abs = s(&tmp.path().join("x.log"));
        assert_eq!(host_path(&s(tmp.path()), &abs), Some(PathBuf::from(&abs)));
        assert_eq!(host_path(&s(tmp.path()), "x.log"), None);
    }

    #[test]
    fn the_wire_form_has_no_verbatim_prefix() {
        assert_eq!(
            wire(Path::new(r"\\?\D:\repo\specs\a.md")),
            "D:/repo/specs/a.md"
        );
        assert_eq!(
            wire(Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\a.md")),
            "//wsl.localhost/Ubuntu/a.md"
        );
        assert_eq!(wire(Path::new("/srv/app/a.md")), "/srv/app/a.md");
    }

    #[test]
    fn ticket_ids_that_are_not_file_names_are_refused() {
        for bad in ["", "..", "a/b", r"a\b", "c:x", "."] {
            assert!(!safe_name(bad), "{bad}");
        }
        assert!(safe_name("ORB-412 add login"));
    }
}
