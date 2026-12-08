//! §6: the `<session>.orchestrator.json` sidecar beside the transcript —
//! `{plan, paused, tokensUsed, tokensPartial, spawnedTotal}`, written on
//! every change, deleted with the session — and the relaunch rule
//! (decision 2026-12-08 · data): every orchestrator loads PAUSED and a plan
//! that was `proposed` becomes `withdrawn` (its CLI call died with the app).

use super::*;
use std::path::{Path, PathBuf};

/// `transcripts/<id>.orchestrator.json`, beside `transcripts/<id>.jsonl`.
pub(crate) fn sidecar_path(app: &AppHandle, session_id: &str) -> Option<PathBuf> {
    let transcript = crate::session::transcript_path(app, session_id)?;
    Some(transcript.with_file_name(format!("{session_id}.orchestrator.json")))
}

pub(crate) fn read_from(path: &Path) -> Option<OrchestratorRecord> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(crate) fn write_to(path: &Path, record: &OrchestratorRecord) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let bytes = serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?;
    crate::fs_util::write_atomic(path, &bytes)
}

/// Best-effort write; a failure is logged, never surfaced to a caller that
/// already changed the in-memory record.
pub(crate) fn save(app: &AppHandle, session_id: &str, record: &OrchestratorRecord) {
    let Some(path) = sidecar_path(app, session_id) else {
        return;
    };
    if let Err(e) = write_to(&path, record) {
        let _ = crate::diagnostics::append_log(
            app,
            "sessions.log",
            &format!("orchestrator sidecar write failed for {session_id}: {e}"),
        );
    }
}

/// FR-19 / §6: the record goes with its session.
pub(crate) fn delete(app: &AppHandle, session_id: &str) {
    if let Some(path) = sidecar_path(app, session_id) {
        let _ = std::fs::remove_file(path);
    }
}

/// The relaunch rule, pure: paused, and a `proposed` plan withdrawn.
pub(crate) fn relaunched(mut record: OrchestratorRecord, now: u64) -> OrchestratorRecord {
    record.paused = true;
    if let Some(plan) = record
        .plan
        .as_mut()
        .filter(|p| p.state == PlanState::Proposed)
    {
        plan.state = PlanState::Withdrawn;
        plan.decided_at = Some(now);
    }
    record
}

/// Load every orchestrator's sidecar after `session::load_persisted`, apply
/// the relaunch rule and write it back. A missing or unreadable sidecar
/// starts an empty (paused) record. Called once from `.setup()`.
pub fn load_all(app: &AppHandle) {
    let (Some(engine), Some(registry)) =
        (app.try_state::<Engine>(), app.try_state::<Orchestrators>())
    else {
        return;
    };
    let now = crate::session::now_ms();
    for id in engine.orchestrator_ids() {
        let record = sidecar_path(app, &id)
            .and_then(|p| read_from(&p))
            .unwrap_or_default();
        registry.with_entry(&id, |e| e.record = relaunched(record, now));
        commit(app, &id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proposed_record() -> OrchestratorRecord {
        OrchestratorRecord {
            plan: Some(OrchestratorPlan {
                id: "plan".into(),
                state: PlanState::Proposed,
                steps: vec![],
                proposed_at: 1,
                decided_at: None,
            }),
            paused: false,
            tokens_used: 42,
            tokens_partial: true,
            spawned_total: 2,
        }
    }

    #[test]
    fn a_relaunch_pauses_and_withdraws_a_pending_plan() {
        let r = relaunched(proposed_record(), 99);
        assert!(r.paused);
        let plan = r.plan.unwrap();
        assert_eq!(plan.state, PlanState::Withdrawn);
        assert_eq!(plan.decided_at, Some(99));
        assert_eq!((r.tokens_used, r.spawned_total), (42, 2));
    }

    #[test]
    fn a_relaunch_leaves_a_decided_plan_alone() {
        let mut record = proposed_record();
        record.plan.as_mut().unwrap().state = PlanState::Approved;
        record.plan.as_mut().unwrap().decided_at = Some(5);
        let r = relaunched(record, 99);
        assert!(r.paused);
        assert_eq!(r.plan.as_ref().unwrap().state, PlanState::Approved);
        assert_eq!(r.plan.unwrap().decided_at, Some(5));
    }

    #[test]
    fn the_sidecar_round_trips_through_disk() {
        let dir = std::env::temp_dir().join(format!("francois-orch-{}", crate::session::uuid()));
        let path = dir.join("transcripts").join("o.orchestrator.json");
        write_to(&path, &proposed_record()).unwrap();
        assert_eq!(read_from(&path), Some(proposed_record()));
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(read_from(&path), None);
        assert_eq!(read_from(&dir.join("missing.json")), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
