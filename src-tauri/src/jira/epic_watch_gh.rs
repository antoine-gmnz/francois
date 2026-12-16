//! jira-epic-cohorte FR-46: the one `gh` call that reads the state of every watched PR of a root.
//!
//! `gh api graphql`, one aliased `pullRequest(number:)` per PR, under one `repository` per repo
//! the PRs' urls name. A list (`gh pr list`) would not do: it is open-only by default and cut at a
//! limit, so a merged PR could fall outside it. Each PR is asked by its number, merged or not.
//!
//! Owner, repo and host come from the url cohorte wrote, and are checked to the characters GitHub
//! allows before they are put in the query; a url that does not pass is not asked about. No
//! `gh auth status` probe first: it would be another spawn, and a call that fails backs off anyway.

use crate::cohorte::{PullRequest, PullRequestState};
use crate::diff::GitHost;
use crate::ipc::{AppError, ErrorCode};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

/// `https://<host>/<owner>/<repo>/pull/<n>` → (host, owner, repo).
pub(crate) fn repo_of(url: &str) -> Option<(String, String, String)> {
    let rest = url.strip_prefix("https://")?;
    let mut parts = rest.split('/');
    let (host, owner, repo, pull) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let name_ok = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    let host_ok = !host.is_empty()
        && host.len() <= 253
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | ':'));
    (pull == "pull" && host_ok && name_ok(owner) && name_ok(repo)).then(|| {
        (
            host.to_ascii_lowercase(),
            owner.to_string(),
            repo.to_string(),
        )
    })
}

/// The host the call goes to (the first PR's), and the query for every PR of that host.
pub(crate) fn query(prs: &[PullRequest]) -> Option<(String, String)> {
    let mut by_repo: BTreeMap<(String, String), Vec<u64>> = BTreeMap::new();
    let mut host = None;
    for pr in prs {
        let Some((h, owner, repo)) = repo_of(&pr.url) else {
            continue;
        };
        if host.get_or_insert_with(|| h.clone()) != &h {
            continue; // one call, one host
        }
        let numbers = by_repo.entry((owner, repo)).or_default();
        if !numbers.contains(&pr.number) {
            numbers.push(pr.number);
        }
    }
    let host = host?;
    let mut q = String::from("query{");
    for (i, ((owner, repo), numbers)) in by_repo.iter().enumerate() {
        q.push_str(&format!(
            "r{i}:repository(owner:\"{owner}\",name:\"{repo}\"){{"
        ));
        for n in numbers {
            q.push_str(&format!("p{n}:pullRequest(number:{n}){{number state}}"));
        }
        q.push('}');
    }
    q.push('}');
    Some((host, q))
}

/// Every `{number, state}` the answer holds. A PR GitHub did not find is simply absent.
pub(crate) fn states(answer: &Value) -> HashMap<u64, PullRequestState> {
    let mut out = HashMap::new();
    let Some(repos) = answer.get("data").and_then(Value::as_object) else {
        return out;
    };
    for pr in repos
        .values()
        .filter_map(Value::as_object)
        .flat_map(|r| r.values())
    {
        let number = pr.get("number").and_then(Value::as_u64);
        let state = pr
            .get("state")
            .cloned()
            .and_then(|s| serde_json::from_value::<PullRequestState>(s).ok());
        if let (Some(n), Some(s)) = (number, state) {
            out.insert(n, s);
        }
    }
    out
}

/// Under WSL: `wsl.exe … --exec bash -lc <WSL_EXEC> _ gh <args>`, as cohorte's spawns. The plain
/// `wsl.exe … -- gh` of the GitHub page hands the line to the distro's shell, which would read the
/// query's quotes, braces and parentheses; here every argument stays one argv element.
pub(crate) fn wsl_argv(root: &str, args: &[&str]) -> Vec<String> {
    let mut argv = crate::wsl::wsl_base_args(root);
    argv.extend(
        ["--exec", "bash", "-lc", crate::wsl::WSL_EXEC, "_", "gh"]
            .iter()
            .chain(args)
            .map(|s| s.to_string()),
    );
    argv
}

/// (exit code, stdout, stderr); -1 when it did not start or did not answer in time.
fn run(root: &str, args: &[&str]) -> (i32, Vec<u8>, String) {
    if let host @ GitHost::Native = GitHost::of(root) {
        let out = crate::github::gh::gh_routed(&host, root, args);
        return (out.code, out.stdout, out.stderr);
    }
    let run = crate::process_util::spawn("wsl.exe")
        .args(wsl_argv(root, args))
        .run_bounded(crate::github::gh::GH_TIMEOUT, OUTPUT_CAP);
    let code = run.status.and_then(|s| s.code()).unwrap_or(-1);
    let stderr = crate::wsl::decode_wsl_output(&run.stderr);
    (code, run.stdout, stderr)
}

/// Thirty-two PRs' `{number, state}` are a few KiB.
const OUTPUT_CAP: usize = 1024 * 1024;

/// The call itself, 15 s at most.
pub(crate) fn read(
    root: &str,
    prs: &[PullRequest],
) -> Result<HashMap<u64, PullRequestState>, AppError> {
    let Some((host, q)) = query(prs) else {
        return Err(AppError::new(
            ErrorCode::GhFailed,
            "no PR url that GitHub can be asked about",
        ));
    };
    let field = format!("query={q}");
    let mut args = vec!["api", "graphql", "-f", field.as_str()];
    if host != "github.com" {
        args.extend(["--hostname", host.as_str()]);
    }
    let (code, stdout, stderr) = run(root, &args);
    // GraphQL answers what it found even when one PR is missing (and `gh` then exits 1).
    let answer: Option<Value> = serde_json::from_slice(&stdout).ok();
    match answer.filter(|a| a.get("data").is_some_and(Value::is_object)) {
        Some(a) => Ok(states(&a)),
        None => Err(AppError::with_detail(
            ErrorCode::GhFailed,
            stderr
                .lines()
                .next()
                .filter(|l| !l.trim().is_empty())
                .unwrap_or("gh did not answer")
                .to_string(),
            serde_json::json!({ "code": code }),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pr(url: &str, number: u64) -> PullRequest {
        PullRequest {
            number,
            url: url.into(),
            state: PullRequestState::Open,
            checks: None,
        }
    }

    #[test]
    fn a_url_names_its_repo_and_nothing_else_gets_in() {
        assert_eq!(
            repo_of("https://github.com/acme/orbit/pull/12"),
            Some(("github.com".into(), "acme".into(), "orbit".into()))
        );
        for bad in [
            "http://github.com/acme/orbit/pull/12",
            "https://github.com/acme/orbit/issues/12",
            "https://github.com/ac\"me/orbit/pull/12",
            "https://github.com/acme/or}bit/pull/12",
            "https://github.com/acme",
        ] {
            assert_eq!(repo_of(bad), None, "{bad}");
        }
    }

    #[test]
    fn one_query_asks_every_pr_by_its_number() {
        let prs = [
            pr("https://github.com/acme/orbit/pull/12", 12),
            pr("https://github.com/acme/orbit/pull/14", 14),
            pr("https://github.com/acme/orbit/pull/12", 12),
            pr("https://github.com/acme/infra/pull/3", 3),
            pr("https://ghe.acme.io/acme/orbit/pull/9", 9), // another host: not in this call
        ];
        let (host, q) = query(&prs).unwrap();
        assert_eq!(host, "github.com");
        assert_eq!(
            q,
            "query{r0:repository(owner:\"acme\",name:\"infra\"){p3:pullRequest(number:3){number state}}\
             r1:repository(owner:\"acme\",name:\"orbit\"){p12:pullRequest(number:12){number state}\
             p14:pullRequest(number:14){number state}}}"
        );
        assert_eq!(query(&[pr("nonsense", 1)]), None);
    }

    #[test]
    fn under_wsl_the_query_is_one_argv_element_that_no_shell_reads() {
        let q = "query=query{a(b:\"c\") {d}}";
        let argv = wsl_argv(
            r"\\wsl.localhost\Ubuntu\home\u\orbit",
            &["api", "graphql", "-f", q],
        );
        assert_eq!(&argv[..4], ["-d", "Ubuntu", "--cd", "/home/u/orbit"]);
        assert_eq!(&argv[4..7], ["--exec", "bash", "-lc"]);
        assert_eq!(argv[7], crate::wsl::WSL_EXEC);
        assert_eq!(&argv[8..], ["_", "gh", "api", "graphql", "-f", q]);
    }

    /// Read-only, against the real `gh` and a public PR: `cargo test -- --ignored live_gh`.
    #[test]
    #[ignore]
    fn live_gh_reads_a_public_pr() {
        let root = std::env::current_dir().unwrap();
        let prs = [pr("https://github.com/cli/cli/pull/1", 1)];
        let got = read(root.to_str().unwrap(), &prs).unwrap();
        assert_eq!(got.len(), 1, "{got:?}");
    }

    #[test]
    fn the_answer_gives_each_state_and_skips_what_github_did_not_find() {
        let answer = json!({"data": {
            "r0": {"p12": {"number": 12, "state": "MERGED"}, "p14": {"number": 14, "state": "CLOSED"}, "p15": null},
            "r1": {"p3": {"number": 3, "state": "OPEN"}}
        }});
        let s = states(&answer);
        assert_eq!(s.len(), 3);
        assert_eq!(s[&12], PullRequestState::Merged);
        assert_eq!(s[&14], PullRequestState::Closed);
        assert_eq!(s[&3], PullRequestState::Open);
        assert!(states(&json!({"errors": []})).is_empty());
    }
}
