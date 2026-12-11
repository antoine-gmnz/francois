//! cohorte-drive-control: what the versioned documents of cohorte ≥ 4.3 add —
//! the `schema` capability rule (`has_controls`), the pending control of a
//! status document, the reply of `autopilot --pause|--cancel|--resume`, and the
//! message of a `cohorte.error/1` document. `documents` calls these while
//! parsing; everything here reads one `serde_json::Value` and nothing else.

use super::documents::{s, s_or};
use super::{ControlReply, PendingControl};
use serde_json::Value;

/// The document's `schema` when it is one of Cohorte's of major 1
/// (`cohorte.<name>/1`, minor allowed: `/1.4`) — `None` otherwise, which is
/// every cohorte 4.2.0 document (they carry no `schema` key).
pub(super) fn schema_v1(doc: &Value) -> Option<&str> {
    let schema = doc.get("schema").and_then(Value::as_str)?;
    let (name, version) = schema.rsplit_once('/')?;
    let major = version.split('.').next().unwrap_or("");
    (name.starts_with("cohorte.") && major == "1").then_some(name)
}

/// cohorte-drive-control: does the CLI that printed `doc` take
/// `autopilot <id> --pause|--cancel|--resume`? Decided from the document, not
/// from `cohorte version` — a 4.3 build reports `4.2.0` until it is released.
/// Every 4.3 `--json` output carries `schema: "cohorte.<name>/1"`; 4.2.0's
/// carry none. A future major is NOT assumed to keep the same verbs.
pub fn has_controls(doc: &Value) -> bool {
    schema_v1(doc).is_some()
}

/// The status document's `control` (see `FeatureState::control`): no key →
/// `None`; `null`, or a shape / action this build does not know → `Some(None)`.
pub(super) fn pending_control(doc: &Value) -> Option<Option<PendingControl>> {
    let c = doc.get("control")?;
    let action = s(c, "action").filter(|a| matches!(a.as_str(), "pause" | "cancel"));
    Some(action.map(|action| PendingControl {
        action,
        at: s_or(c, "at", ""),
        by: s_or(c, "by", "cli"),
    }))
}

/// `cohorte.autopilot-control/1` → `{action, state}`, only with the documented
/// words; anything else is not a control reply this build understands.
pub(super) fn control_reply(doc: &Value) -> Option<ControlReply> {
    if schema_v1(doc)? != "cohorte.autopilot-control" {
        return None;
    }
    let action =
        s(doc, "action").filter(|a| matches!(a.as_str(), "pause" | "cancel" | "resume"))?;
    let state = s(doc, "state")
        .filter(|st| matches!(st.as_str(), "requested" | "applied" | "withdrawn"))?;
    Some(ControlReply { action, state })
}

pub(super) fn error_message(doc: &Value) -> Option<String> {
    if schema_v1(doc)? != "cohorte.error" {
        return None;
    }
    doc.get("error")
        .and_then(|e| s(e, "message"))
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cohorte::documents::{
        feature_state_from_feature, parse_action, parse_status, parse_ticket_list,
    };
    use crate::cohorte::poller::{apply_feature, apply_list, apply_status};
    use crate::cohorte::{documents, RootDocs, WaitingCode};

    const LIST: &str = include_str!("fixtures/v4.2.0/ticket-list.json");
    const STATUS_CP2: &str = include_str!("fixtures/v4.2.0/status-cp2.json");
    const STATUS_FRAMING: &str = include_str!("fixtures/v4.2.0/status-framing.json");
    const ACT_CP2: &str = include_str!("fixtures/v4.2.0/autopilot-cp2.json");
    const STATUS_CP2_ANSWER_AT: &str =
        include_str!("fixtures/v4.3.0/status-cp2-answer-at-terminal.json");
    const LIST_43: &str = include_str!("fixtures/v4.3.0/ticket-list.json");
    const STATUS_AFTER_CANCEL: &str = include_str!("fixtures/v4.3.0/status-after-cancel.json");
    const CONTROL_PAUSE: &str = include_str!("fixtures/v4.3.0/control-pause-requested.json");
    const CONTROL_RESUME: &str = include_str!("fixtures/v4.3.0/control-resume-withdrawn.json");
    const CONTROL_CANCEL: &str = include_str!("fixtures/v4.3.0/control-cancel.json");
    const STATUS_PAUSE_PENDING: &str = include_str!("fixtures/v4.3.0/status-pause-pending.json");
    const STATUS_NO_CONTROL: &str = include_str!("fixtures/v4.3.0/status-no-control.json");
    const CONTROL_NOT_RUNNING: &str = include_str!("fixtures/v4.3.0/control-not-running.json");

    fn list() -> documents::TicketList {
        parse_ticket_list(LIST).unwrap()
    }

    // ---------- cohorte-drive-control ----------

    #[test]
    fn controls_follow_a_versioned_schema_of_major_1() {
        let yes = |s: &str| has_controls(&serde_json::json!({ "schema": s }));
        assert!(yes("cohorte.autopilot-status/1"));
        assert!(yes("cohorte.ticket-list/1"));
        assert!(yes("cohorte.autopilot-status/1.4"));
        assert!(!yes("cohorte.autopilot-status/2"));
        assert!(!yes("cohorte.autopilot-status"));
        assert!(!yes("other.autopilot-status/1"));
        assert!(!yes("cohorte.x/1x"));
        assert!(!has_controls(&serde_json::json!({})));
        assert!(!has_controls(&serde_json::json!({ "schema": 1 })));
    }

    #[test]
    fn a_4_2_cli_has_no_drive_controls() {
        assert!(!parse_status(STATUS_CP2, None, 0).unwrap().state.controls);
        assert!(
            !parse_status(STATUS_FRAMING, None, 0)
                .unwrap()
                .state
                .controls
        );
        let l = parse_ticket_list(LIST).unwrap();
        assert!(!l.controls);
        let st = feature_state_from_feature(&l.features[0].1, None, 1, l.controls).unwrap();
        assert!(!st.controls);
        assert!(
            !parse_action(ACT_CP2, None, 0)
                .unwrap()
                .feature
                .unwrap()
                .controls
        );
        let v = serde_json::to_value(parse_status(STATUS_CP2, None, 0).unwrap().state).unwrap();
        assert_eq!(v["controls"], false);
    }

    #[test]
    fn a_4_3_cli_has_drive_controls_on_every_document() {
        assert!(
            parse_status(STATUS_AFTER_CANCEL, None, 0)
                .unwrap()
                .state
                .controls
        );
        assert!(
            parse_status(STATUS_CP2_ANSWER_AT, None, 0)
                .unwrap()
                .state
                .controls
        );
        let l = parse_ticket_list(LIST_43).unwrap();
        assert!(l.controls);
        for (_, raw) in &l.features {
            assert!(
                feature_state_from_feature(raw, None, 1, l.controls)
                    .unwrap()
                    .controls
            );
        }
        let a = parse_action(CONTROL_PAUSE, None, 0).unwrap();
        assert!(a.feature.unwrap().controls);
        let v = serde_json::to_value(parse_status(STATUS_AFTER_CANCEL, None, 0).unwrap().state)
            .unwrap();
        assert_eq!(v["controls"], true);
    }

    #[test]
    fn the_three_control_replies_parse_to_action_and_state() {
        let pause = parse_action(CONTROL_PAUSE, None, 0).unwrap();
        assert_eq!(
            pause.control,
            Some(ControlReply {
                action: "pause".into(),
                state: "requested".into()
            })
        );
        assert_eq!(pause.feature.unwrap().feature.phase, "autopilot");

        let resume = parse_action(CONTROL_RESUME, None, 0).unwrap();
        assert_eq!(
            resume.control,
            Some(ControlReply {
                action: "resume".into(),
                state: "withdrawn".into()
            })
        );
        assert_eq!(resume.feature.unwrap().feature.phase, "autopilot");

        let cancel = parse_action(CONTROL_CANCEL, None, 0).unwrap();
        assert_eq!(
            cancel.control,
            Some(ControlReply {
                action: "cancel".into(),
                state: "applied".into()
            })
        );
        let f = cancel.feature.unwrap();
        assert_eq!(f.waiting.code, WaitingCode::Checkpoint);
        assert_eq!(f.waiting.word, "cp2");
        assert!(f
            .waiting
            .reason
            .unwrap()
            .starts_with("cancelled from a terminal"));
    }

    #[test]
    fn only_a_control_document_carries_a_control_reply() {
        assert_eq!(parse_action(ACT_CP2, None, 0).unwrap().control, None);
        assert_eq!(
            parse_action(STATUS_AFTER_CANCEL, None, 0).unwrap().control,
            None
        );
        // a control document of another major is not read
        let mut v: Value = serde_json::from_str(CONTROL_PAUSE).unwrap();
        v["schema"] = "cohorte.autopilot-control/2".into();
        assert_eq!(parse_action(&v.to_string(), None, 0).unwrap().control, None);
        // nor one whose words are not the documented ones
        let mut v: Value = serde_json::from_str(CONTROL_PAUSE).unwrap();
        v["state"] = "exploded".into();
        assert_eq!(parse_action(&v.to_string(), None, 0).unwrap().control, None);
    }

    #[test]
    fn an_error_document_on_stdout_yields_its_message() {
        let d = parse_action(CONTROL_NOT_RUNNING, None, 0).unwrap();
        assert_eq!(
            d.error.as_deref(),
            Some("export-csv is not running the autopilot (it is at CP2) — nothing to pause")
        );
        assert!(d.feature.is_none() && d.control.is_none());
        assert_eq!(parse_action(ACT_CP2, None, 0).unwrap().error, None);
    }

    #[test]
    fn a_pending_pause_is_read_from_the_status_document() {
        let d = parse_status(STATUS_PAUSE_PENDING, None, 0).unwrap();
        assert_eq!(d.state.waiting.code, WaitingCode::None);
        assert_eq!(
            d.state.control,
            Some(Some(PendingControl {
                action: "pause".into(),
                at: "2026-12-07T17:06:42.345Z".into(),
                by: "cli".into(),
            }))
        );
        let v = serde_json::to_value(&d.state).unwrap();
        assert_eq!(v["control"]["action"], "pause");
        assert_eq!(v["control"]["by"], "cli");
    }

    #[test]
    fn control_null_absent_and_unknown_stay_distinct() {
        // 4.3 with nothing pending: known, none → `control: null` on the wire
        let d = parse_status(STATUS_NO_CONTROL, None, 0).unwrap();
        assert_eq!(d.state.control, Some(None));
        let v = serde_json::to_value(&d.state).unwrap();
        assert!(v.get("control").is_some_and(Value::is_null), "{v}");
        // 4.2.0 / an older 4.3 build: no key → unknown → field omitted
        for doc in [STATUS_CP2, STATUS_AFTER_CANCEL] {
            let d = parse_status(doc, None, 0).unwrap();
            assert_eq!(d.state.control, None);
            assert!(serde_json::to_value(&d.state)
                .unwrap()
                .get("control")
                .is_none());
        }
        // list and action documents never say
        let l = parse_ticket_list(LIST_43).unwrap();
        assert_eq!(
            feature_state_from_feature(&l.features[0].1, None, 0, true)
                .unwrap()
                .control,
            None
        );
        assert_eq!(
            parse_action(CONTROL_PAUSE, None, 0)
                .unwrap()
                .feature
                .unwrap()
                .control,
            None
        );
        // an action Francois does not know is read as nothing pending
        let mut v: Value = serde_json::from_str(STATUS_PAUSE_PENDING).unwrap();
        v["control"]["action"] = "explode".into();
        assert_eq!(
            parse_status(&v.to_string(), None, 0).unwrap().state.control,
            Some(None)
        );
    }

    // ---------- cohorte-drive-control: `controls` in same_content ----------

    #[test]
    fn a_4_3_cli_polled_again_and_again_emits_nothing_new_for_controls() {
        let mut docs = RootDocs::default();
        apply_list(
            &mut docs,
            "/r",
            parse_ticket_list(LIST_43).unwrap(),
            None,
            1,
        );
        assert!(docs.features.values().all(|f| f.controls));
        let ev = apply_list(
            &mut docs,
            "/r",
            parse_ticket_list(LIST_43).unwrap(),
            None,
            2,
        );
        assert!(ev.is_empty(), "{ev:?}");
        // the status document of the same CLI agrees with the list on `controls`
        apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_AFTER_CANCEL, None, 3).unwrap(),
        );
        let again = apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_AFTER_CANCEL, None, 4).unwrap(),
        );
        assert!(again.is_empty(), "{again:?}");
        assert!(docs.features["remind-patients"].controls);
    }

    #[test]
    fn a_cli_upgraded_in_place_changes_controls_once() {
        let mut docs = RootDocs::default();
        apply_list(&mut docs, "/r", list(), None, 1);
        let old = docs.features["add-login"].clone();
        assert!(!old.controls);
        let mut upgraded = old.clone();
        upgraded.controls = true;
        assert!(!old.same_content(&upgraded), "controls is content");
        let ev = apply_feature(&mut docs, "/r", upgraded.clone());
        assert_eq!(ev.len(), 1);
        assert!(apply_feature(&mut docs, "/r", upgraded).is_empty());
    }

    #[test]
    fn a_pending_control_appearing_or_going_is_a_change() {
        let mut docs = RootDocs::default();
        apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_NO_CONTROL, None, 1).unwrap(),
        );
        let ev = apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_PAUSE_PENDING, None, 2).unwrap(),
        );
        assert_eq!(ev.len(), 1, "{ev:?}");
        assert!(apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_PAUSE_PENDING, None, 3).unwrap()
        )
        .is_empty());
        let gone = apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_NO_CONTROL, None, 4).unwrap(),
        );
        assert_eq!(gone.len(), 1, "{gone:?}");
    }

    #[test]
    fn a_list_document_does_not_forget_a_known_control_of_a_running_feature() {
        let mut docs = RootDocs::default();
        apply_status(
            &mut docs,
            "/r",
            parse_status(STATUS_PAUSE_PENDING, None, 1).unwrap(),
        );
        let mut raw: serde_json::Value = serde_json::from_str(STATUS_PAUSE_PENDING).unwrap();
        raw["feature"]["updatedAt"] = "later".into(); // a list feature that differs
        let list = documents::TicketList {
            tickets: vec![],
            features: vec![("remind-patients".into(), raw["feature"].clone())],
            controls: true,
            specs: Default::default(),
        };
        apply_list(&mut docs, "/r", list, None, 2);
        assert!(docs.features["remind-patients"]
            .control
            .as_ref()
            .is_some_and(|c| c.is_some()));
    }
}
