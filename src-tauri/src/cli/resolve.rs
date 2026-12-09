//! cli-companion FR-18: which tracked session does a directory belong to?
//!
//! A session is a candidate when its `cwd` equals the given path or is a
//! proper ancestor of it — compared component by component, never as a string
//! prefix (`/work/api` is not an ancestor of `/work/api2`). Only the longest
//! such `cwd` is kept; one left -> it, several -> ambiguous, none -> not found.

use super::SessionRow;
use crate::wsl;

/// How paths compare on this host.
#[derive(Clone, Copy)]
pub(crate) struct Rules {
    /// Windows and macOS compare case-insensitively, Linux does not.
    pub case_insensitive: bool,
    /// Windows: `/mnt/c/x` is the same place as `C:\x` (wsl-filesystem).
    pub translate_mnt: bool,
}

impl Rules {
    pub fn host() -> Self {
        Self {
            case_insensitive: cfg!(any(windows, target_os = "macos")),
            translate_mnt: cfg!(windows),
        }
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Resolution {
    One(String),
    /// `(id, name)` of every tie, in session order.
    Ambiguous(Vec<(String, String)>),
    NotFound,
}

/// A path split into a root and its components, ready for prefix comparison.
#[derive(Debug, PartialEq)]
struct PathKey {
    root: String,
    comps: Vec<String>,
    /// Compare components case-insensitively (never for a WSL distro's own
    /// Linux filesystem, which is case-sensitive wherever it is mounted).
    fold: bool,
}

fn key(path: &str, rules: Rules) -> Option<PathKey> {
    // A WSL UNC path: the distro name folds, the Linux path never does.
    if let Some((distro, linux)) = wsl::wsl_unc_to_linux(path) {
        return Some(PathKey {
            root: format!("wsl:{}", distro.to_lowercase()),
            comps: components(&linux),
            fold: false,
        });
    }
    let mut p = crate::fs_util::norm_path(path);
    if let Some(rest) = p.strip_prefix("//?/") {
        // `\\?\C:\x` — the verbatim spelling of a drive path.
        p = rest.to_string();
    }
    let b = p.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        // `C:` alone or `C:/…`; `C:foo` is drive-relative, not absolute.
        if b.len() > 2 && b[2] != b'/' {
            return None;
        }
        return Some(drive_key(&p[..1], &p[2..], rules));
    }
    if rules.translate_mnt {
        if let Some(rest) = p.strip_prefix("/mnt/") {
            let mut it = rest.splitn(2, '/');
            let letter = it.next().unwrap_or("");
            if letter.len() == 1 && letter.as_bytes()[0].is_ascii_alphabetic() {
                return Some(drive_key(letter, it.next().unwrap_or(""), rules));
            }
        }
    }
    if p.starts_with('/') {
        return Some(PathKey {
            root: "/".into(),
            comps: components(&p),
            fold: rules.case_insensitive,
        });
    }
    None
}

fn drive_key(letter: &str, rest: &str, rules: Rules) -> PathKey {
    PathKey {
        root: format!("{}:", letter.to_uppercase()),
        comps: components(rest),
        fold: rules.case_insensitive,
    }
}

/// Split on `/`, dropping empty and `.` components and applying `..` lexically.
fn components(p: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in p.split('/') {
        match c {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            c => out.push(c.to_string()),
        }
    }
    out
}

fn same(a: &str, b: &str, fold: bool) -> bool {
    if fold {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

/// `ancestor` equals `path` or is a proper ancestor of it.
fn contains(ancestor: &PathKey, path: &PathKey) -> bool {
    ancestor.root == path.root
        && ancestor.comps.len() <= path.comps.len()
        && ancestor
            .comps
            .iter()
            .zip(&path.comps)
            .all(|(a, b)| same(a, b, ancestor.fold))
}

pub(crate) fn resolve_cwd(sessions: &[SessionRow], cwd: &str, rules: Rules) -> Resolution {
    let Some(target) = key(cwd, rules) else {
        return Resolution::NotFound;
    };
    let mut best: Vec<&SessionRow> = Vec::new();
    let mut best_len = 0usize;
    for s in sessions {
        let Some(k) = key(&s.cwd, rules) else {
            continue;
        };
        if !contains(&k, &target) {
            continue;
        }
        match k.comps.len().cmp(&best_len) {
            _ if best.is_empty() => {
                best_len = k.comps.len();
                best.push(s);
            }
            std::cmp::Ordering::Greater => {
                best_len = k.comps.len();
                best = vec![s];
            }
            std::cmp::Ordering::Equal => best.push(s),
            std::cmp::Ordering::Less => {}
        }
    }
    match best.as_slice() {
        [] => Resolution::NotFound,
        [one] => Resolution::One(one.id.clone()),
        many => Resolution::Ambiguous(
            many.iter()
                .map(|s| (s.id.clone(), s.name.clone()))
                .collect(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::testutil::FakeHost;

    const CI: Rules = Rules {
        case_insensitive: true,
        translate_mnt: true,
    };
    const CS: Rules = Rules {
        case_insensitive: false,
        translate_mnt: false,
    };

    fn rows(list: &[(&str, &str)]) -> Vec<SessionRow> {
        list.iter()
            .map(|(id, cwd)| FakeHost::row(id, &format!("n-{id}"), cwd))
            .collect()
    }

    fn one(r: Resolution) -> String {
        match r {
            Resolution::One(id) => id,
            other => panic!("expected One, got {other:?}"),
        }
    }

    #[test]
    fn exact_match_and_subdirectory_resolve() {
        let s = rows(&[("a", "/work/api")]);
        assert_eq!(one(resolve_cwd(&s, "/work/api", CS)), "a");
        assert_eq!(one(resolve_cwd(&s, "/work/api/src/deep", CS)), "a");
        assert_eq!(one(resolve_cwd(&s, "/work/api/", CS)), "a");
    }

    #[test]
    fn a_string_prefix_is_not_an_ancestor() {
        let s = rows(&[("a", "/work/api")]);
        assert_eq!(resolve_cwd(&s, "/work/api2", CS), Resolution::NotFound);
        assert_eq!(resolve_cwd(&s, "/work", CS), Resolution::NotFound);
    }

    #[test]
    fn the_longest_cwd_wins() {
        let s = rows(&[("outer", "/work"), ("inner", "/work/api")]);
        assert_eq!(one(resolve_cwd(&s, "/work/api/src", CS)), "inner");
        assert_eq!(one(resolve_cwd(&s, "/work/other", CS)), "outer");
    }

    #[test]
    fn a_tie_on_the_longest_cwd_is_ambiguous_with_both_candidates() {
        let s = rows(&[("a", "/work/api"), ("b", "/work/api"), ("c", "/work")]);
        assert_eq!(
            resolve_cwd(&s, "/work/api/x", CS),
            Resolution::Ambiguous(vec![("a".into(), "n-a".into()), ("b".into(), "n-b".into())])
        );
    }

    #[test]
    fn case_matters_only_where_the_host_says_so() {
        let s = rows(&[("a", "/Work/Api")]);
        assert_eq!(resolve_cwd(&s, "/work/api", CS), Resolution::NotFound);
        assert_eq!(one(resolve_cwd(&s, "/work/API/x", CI)), "a");
    }

    #[test]
    fn windows_paths_fold_case_the_drive_and_the_separator_flavour() {
        let s = rows(&[("a", "C:\\Users\\Me\\Repo")]);
        assert_eq!(one(resolve_cwd(&s, "c:/users/me/repo/src", CI)), "a");
        assert_eq!(one(resolve_cwd(&s, "\\\\?\\c:\\Users\\Me\\Repo", CI)), "a");
        assert_eq!(
            resolve_cwd(&s, "D:\\Users\\Me\\Repo", CI),
            Resolution::NotFound
        );
    }

    #[test]
    fn a_drive_relative_or_relative_path_never_matches() {
        let s = rows(&[("a", "C:\\Repo"), ("b", "/work")]);
        assert_eq!(resolve_cwd(&s, "C:Repo", CI), Resolution::NotFound);
        assert_eq!(resolve_cwd(&s, "work", CS), Resolution::NotFound);
    }

    #[test]
    fn dot_dot_is_applied_lexically() {
        let s = rows(&[("a", "/work/api")]);
        assert_eq!(one(resolve_cwd(&s, "/work/api/src/../lib", CS)), "a");
        assert_eq!(
            resolve_cwd(&s, "/work/api/../other", CS),
            Resolution::NotFound
        );
    }

    #[test]
    fn wsl_mnt_and_drive_forms_are_the_same_place_on_windows() {
        let s = rows(&[("a", "C:\\Repo")]);
        assert_eq!(one(resolve_cwd(&s, "/mnt/c/repo/src", CI)), "a");
        let s = rows(&[("a", "/mnt/c/Repo")]);
        assert_eq!(one(resolve_cwd(&s, "C:\\repo", CI)), "a");
        // Off Windows `/mnt/c` is just a directory.
        assert_eq!(
            resolve_cwd(&rows(&[("a", "C:\\Repo")]), "/mnt/c/Repo", CS),
            Resolution::NotFound
        );
    }

    #[test]
    fn wsl_unc_forms_match_each_other_and_keep_linux_case() {
        let s = rows(&[("a", "\\\\wsl$\\Ubuntu\\home\\u\\api")]);
        assert_eq!(
            one(resolve_cwd(
                &s,
                "\\\\wsl.localhost\\ubuntu\\home\\u\\api\\src",
                CI
            )),
            "a"
        );
        assert_eq!(
            resolve_cwd(&s, "\\\\wsl$\\Ubuntu\\home\\u\\API", CI),
            Resolution::NotFound
        );
        assert_eq!(
            resolve_cwd(&s, "\\\\wsl$\\Debian\\home\\u\\api", CI),
            Resolution::NotFound
        );
    }

    #[test]
    fn no_sessions_is_not_found() {
        assert_eq!(resolve_cwd(&[], "/work", CS), Resolution::NotFound);
    }
}
