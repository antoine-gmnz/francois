//! FR-27 (JI-7, FRAN-34): a session's criteria report.
//!
//! **Ask for evidence** sends the session a core-authored turn (`prompt`) asking it to end its
//! reply with one fenced ```` ```francois-criteria ```` block holding
//! `[{ "index": n, "met": true|false, "evidence": "…" }]`. `parse` reads the **last** such block
//! of that turn's final assistant message — bounded (≤ 32 items, evidence ≤ 500 chars, indices
//! inside the criteria list) and pure. Anything else is a typed failure, never a guess. The
//! prompt text lives here only (decision 2026-08-23 *instruction text never crosses IPC*).
//!
//! FR-37 (JI-8, FRAN-35): opening **Hand back** sends the same turn extended to also ask for a
//! hand-back summary in a ```` ```francois-handback ```` block (`prompt_with_hand_back`);
//! `parse_hand_back` reads the last such block, trimmed and cut to 16 KiB.

use super::work::ProposalInput;
use serde::Deserialize;

pub const FENCE: &str = "francois-criteria";
/// FR-27 bounds.
pub const MAX_ITEMS: usize = 32;
pub const EVIDENCE_MAX: usize = 500;
/// FR-37: the hand-back draft's fence and its bound (bytes — the comment's own 16 KiB cap).
pub const HANDBACK_FENCE: &str = "francois-handback";
pub const HANDBACK_MAX: usize = 16 * 1024;

/// contract `report.failed.reason` (`busy` is decided before a turn is sent).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportFailure {
    NoBlock,
    Malformed,
}

/// The turn sent to the session. The criteria are the ticket's own (FR-39: ticket text goes only
/// to a session started on that ticket, in this turn).
pub fn prompt(key: &str, criteria: &[String]) -> String {
    let mut out = format!(
        "Francois asks for a progress report on {key}'s acceptance criteria. Do not change any \
         file for this. For each criterion below, say whether the work in this session meets it, \
         and name your evidence: the files changed, the tests or commands run and their result. \
         Say \"not met\" when you have no evidence.\n\n"
    );
    for (i, c) in criteria.iter().enumerate() {
        out.push_str(&format!("{i}. {c}\n"));
    }
    out.push_str(&format!(
        "\nEnd your reply with exactly one fenced block tagged `{FENCE}` holding a JSON array, one \
         object per criterion, using the numbers above as `index`:\n\n```{FENCE}\n\
         [{{ \"index\": 0, \"met\": true, \"evidence\": \"<files, tests, commands>\" }}]\n```\n\
         Keep each evidence under {EVIDENCE_MAX} characters. A user reviews every item; nothing \
         is ticked for them."
    ));
    out
}

/// FR-37: the report turn, extended to ask for the hand-back draft. With no known criteria it
/// asks for the draft alone.
pub fn prompt_with_hand_back(key: &str, criteria: &[String]) -> String {
    let mut out = if criteria.is_empty() {
        format!("Francois is handing {key} back. Do not change any file for this.\n")
    } else {
        prompt(key, criteria)
    };
    out.push_str(&format!(
        "\n\nAlso write the comment that will be posted on {key} when it is handed back: a short \
         plain-text summary of what this session changed and how it was verified, for the \
         ticket's reporter. Put it in exactly one fenced block tagged `{HANDBACK_FENCE}`:\n\n\
         ```{HANDBACK_FENCE}\n<summary>\n```\n\
         The user reads and edits it before anything is posted."
    ));
    out
}

/// FR-37: the hand-back draft — the last ```` ```francois-handback ```` block, trimmed and cut to
/// `HANDBACK_MAX` bytes on a character boundary. `None` when absent or empty.
pub fn parse_hand_back(text: &str) -> Option<String> {
    let body = last_block(text, HANDBACK_FENCE)?.trim();
    let mut end = body.len().min(HANDBACK_MAX);
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    let draft = body[..end].trim_end();
    (!draft.is_empty()).then(|| draft.to_string())
}

/// The body of the LAST ```` ```<fence> ```` block in `text`, if one is closed.
fn last_block<'a>(text: &'a str, fence: &str) -> Option<&'a str> {
    let open = format!("```{fence}");
    let start = text.rfind(&open)?;
    let after = &text[start + open.len()..];
    // The fence line ends at the first newline; anything after the tag on that line is ignored.
    let body_start = after.find('\n')? + 1;
    let body = &after[body_start..];
    let end = body.find("```")?;
    Some(&body[..end])
}

#[derive(Deserialize)]
struct RawItem {
    index: i64,
    met: bool,
    #[serde(default)]
    evidence: String,
}

/// FR-27: parse the report. Items whose index is outside `0..criteria_len` are dropped; evidence
/// is trimmed and cut to 500 characters; a later item for the same index wins.
pub fn parse(text: &str, criteria_len: usize) -> Result<Vec<ProposalInput>, ReportFailure> {
    let body = last_block(text, FENCE).ok_or(ReportFailure::NoBlock)?;
    let items: Vec<RawItem> =
        serde_json::from_str(body.trim()).map_err(|_| ReportFailure::Malformed)?;
    if items.len() > MAX_ITEMS {
        return Err(ReportFailure::Malformed);
    }
    let mut out: Vec<ProposalInput> = Vec::new();
    for item in items {
        let Ok(index) = usize::try_from(item.index) else {
            continue;
        };
        if index >= criteria_len {
            continue;
        }
        let evidence: String = item.evidence.trim().chars().take(EVIDENCE_MAX).collect();
        out.retain(|p| p.index != index);
        out.push(ProposalInput {
            index,
            met: item.met,
            evidence,
        });
    }
    out.sort_by_key(|p| p.index);
    Ok(out)
}

/// What a settled report turn yields: the proposals to record and, for a hand-back request
/// (FR-37), the draft. A hand-back turn whose criteria block is missing or bad still delivers its
/// draft (with no proposals); it fails only when neither arrived.
pub fn settle(
    text: Option<&str>,
    criteria_len: usize,
    hand_back: bool,
) -> Result<(Vec<ProposalInput>, Option<String>), ReportFailure> {
    let text = text.ok_or(ReportFailure::NoBlock)?;
    if !hand_back {
        return parse(text, criteria_len).map(|p| (p, None));
    }
    let draft = parse_hand_back(text);
    let criteria = if criteria_len == 0 {
        Err(ReportFailure::NoBlock)
    } else {
        parse(text, criteria_len)
    };
    match (criteria, draft) {
        (Ok(p), draft) => Ok((p, draft)),
        (Err(_), Some(draft)) => Ok((Vec::new(), Some(draft))),
        (Err(e), None) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(block: &str) -> String {
        format!("Here is where things stand.\n\n```{FENCE}\n{block}\n```\n")
    }

    #[test]
    fn reads_the_items_in_index_order() {
        let r = reply(
            r#"[{"index":1,"met":false,"evidence":"no test yet"},{"index":0,"met":true,"evidence":" auth/callback.ts +34 -19 · test passes "}]"#,
        );
        let p = parse(&r, 3).unwrap();
        assert_eq!(
            p,
            vec![
                ProposalInput {
                    index: 0,
                    met: true,
                    evidence: "auth/callback.ts +34 -19 · test passes".into()
                },
                ProposalInput {
                    index: 1,
                    met: false,
                    evidence: "no test yet".into()
                },
            ]
        );
    }

    #[test]
    fn takes_the_last_block() {
        let text = format!(
            "{}\nthen again\n{}",
            reply(r#"[{"index":0,"met":false,"evidence":"old"}]"#),
            reply(r#"[{"index":0,"met":true,"evidence":"new"}]"#)
        );
        assert_eq!(parse(&text, 1).unwrap()[0].evidence, "new");
    }

    #[test]
    fn no_block_and_malformed_are_typed_failures() {
        assert_eq!(parse("nothing here", 2), Err(ReportFailure::NoBlock));
        assert_eq!(
            parse(&format!("```{FENCE}\n[1,2"), 2),
            Err(ReportFailure::NoBlock)
        );
        assert_eq!(parse(&reply("{not json"), 2), Err(ReportFailure::Malformed));
        assert_eq!(
            parse(&reply(r#"{"index":0}"#), 2),
            Err(ReportFailure::Malformed)
        );
        assert_eq!(
            parse(&reply(r#"[{"index":0}]"#), 2),
            Err(ReportFailure::Malformed)
        );
        // an ordinary json fence is not a report
        assert_eq!(parse("```json\n[]\n```", 2), Err(ReportFailure::NoBlock));
    }

    #[test]
    fn is_bounded() {
        let many: Vec<String> = (0..33)
            .map(|i| format!(r#"{{"index":{i},"met":true}}"#))
            .collect();
        assert_eq!(
            parse(&reply(&format!("[{}]", many.join(","))), 40),
            Err(ReportFailure::Malformed)
        );
        let long = "x".repeat(900);
        let p = parse(
            &reply(&format!(
                r#"[{{"index":0,"met":true,"evidence":"{long}"}}]"#
            )),
            1,
        )
        .unwrap();
        assert_eq!(p[0].evidence.chars().count(), EVIDENCE_MAX);
        let p = parse(
            &reply(r#"[{"index":-1,"met":true},{"index":5,"met":true},{"index":0,"met":true}]"#),
            2,
        )
        .unwrap();
        assert_eq!(p.iter().map(|x| x.index).collect::<Vec<_>>(), vec![0]);
    }

    #[test]
    fn the_prompt_numbers_the_criteria_and_names_the_fence() {
        let p = prompt(
            "ORB-412",
            &[
                "a retried callback keeps state".into(),
                "billing too".into(),
            ],
        );
        assert!(p.contains("ORB-412"));
        assert!(p.contains("0. a retried callback keeps state\n1. billing too\n"));
        assert!(p.contains(&format!("```{FENCE}")));
    }

    #[test]
    fn the_hand_back_prompt_adds_the_draft_fence_and_works_without_criteria() {
        let p = prompt_with_hand_back("ORB-412", &["billing too".into()]);
        assert!(p.starts_with(&prompt("ORB-412", &["billing too".into()])));
        assert!(p.contains(&format!("```{HANDBACK_FENCE}")));
        let bare = prompt_with_hand_back("ORB-412", &[]);
        assert!(bare.contains("ORB-412"));
        assert!(bare.contains(&format!("```{HANDBACK_FENCE}")));
        assert!(!bare.contains(&format!("```{FENCE}")));
    }

    #[test]
    fn the_hand_back_draft_is_the_last_block_trimmed_and_bounded() {
        let text = format!(
            "```{HANDBACK_FENCE}\nold\n```\n```{FENCE}\n[]\n```\n```{HANDBACK_FENCE}\n  Fixed the retry.\n\nTests pass.  \n```\n"
        );
        assert_eq!(
            parse_hand_back(&text).as_deref(),
            Some("Fixed the retry.\n\nTests pass.")
        );
        assert_eq!(parse_hand_back("no block"), None);
        assert_eq!(
            parse_hand_back(&format!("```{HANDBACK_FENCE}\n   \n```")),
            None
        );
        let long = "é".repeat(HANDBACK_MAX);
        let d = parse_hand_back(&format!("```{HANDBACK_FENCE}\n{long}\n```")).unwrap();
        assert!(d.len() <= HANDBACK_MAX);
        assert!(d.chars().all(|c| c == 'é'));
    }

    #[test]
    fn settle_delivers_a_draft_even_without_a_criteria_block() {
        let criteria = reply(r#"[{"index":0,"met":true,"evidence":"e"}]"#);
        let draft = format!("```{HANDBACK_FENCE}\nDone.\n```");
        // Ask for evidence: no draft is read even if one is there.
        let (p, d) = settle(Some(&format!("{criteria}{draft}")), 1, false).unwrap();
        assert_eq!((p.len(), d), (1, None));
        // Hand back: both, the draft alone, or a failure only when neither arrived.
        let (p, d) = settle(Some(&format!("{criteria}{draft}")), 1, true).unwrap();
        assert_eq!((p.len(), d.as_deref()), (1, Some("Done.")));
        let (p, d) = settle(Some(&draft), 1, true).unwrap();
        assert_eq!((p.len(), d.as_deref()), (0, Some("Done.")));
        let (p, d) = settle(Some(&draft), 0, true).unwrap();
        assert_eq!((p.len(), d.as_deref()), (0, Some("Done.")));
        assert_eq!(
            settle(Some("nothing"), 1, true),
            Err(ReportFailure::NoBlock)
        );
        assert_eq!(
            settle(Some(&reply("{bad")), 1, true),
            Err(ReportFailure::Malformed)
        );
        assert_eq!(settle(None, 1, true), Err(ReportFailure::NoBlock));
        assert_eq!(
            settle(Some("nothing"), 1, false),
            Err(ReportFailure::NoBlock)
        );
    }
}
