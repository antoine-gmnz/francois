//! jira-epic-cohorte FR-50 (EP-9, FRAN-113): *Stop all*'s last step — `cohorte autopilot <id>
//! --pause` to every drive Francois owns, one command at a time, and `FleetStep.cohorte.pause` for
//! every ticket step: what was asked, or why nothing could be.
//!
//! The first three steps (hold the queue, take back the starts whose `take` was not sent, brake
//! the turns) are the engine's, done before this runs (`session::orchestrator_stop_all`). This one
//! runs on the driver's worker, after whatever command it was in the middle of, so it never
//! overlaps a `take` of the same root (FR-16).
//!
//! What a drive is read from: cohorte's kept documents (`EpicIo::drive`), no command. A drive
//! driven by another terminal or `cohorte ui` is `elsewhere`, and gets no command:
//! cohorte-drive-control keeps its controls to the drives Francois sees as its own (its §7).

use super::epic_drive::{Driver, EpicIo};
use crate::cohorte::WaitingCode;
use crate::ipc::ErrorCode;
use crate::orchestrator::ticket::{StepCohorte, StepPause};
use crate::orchestrator::FleetStepState;

/// What cohorte's documents say of one feature's drive.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DriveFacts {
    pub phase: String,
    pub waiting: WaitingCode,
    /// The CLI takes `autopilot --pause` (cohorte-drive-control FR-1: ≥ 4.3, read from `schema`).
    pub controls: bool,
}

/// The phases in which a cohorte process works on the feature by itself. Every other one rests on
/// a person (CP1, CP2, CP3, a question), on GitHub (`pr`), or is over.
const DRIVING: [&str; 7] = [
    "provisioning",
    "framing",
    "freezing",
    "autopilot",
    "shipping",
    "closing",
    "merging",
];

/// What *Stop all* does with one feature.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    /// Nothing runs: nothing to pause, nothing to say.
    Nothing,
    /// A drive runs that no command can pause: the card says why.
    Report(StepPause),
    /// `autopilot --pause`.
    Pause,
}

/// First match wins: someone else's drive, a drive at rest, a CLI without the controls, a stage
/// that cannot pause, then the pause.
pub(crate) fn verdict(drive: Option<&DriveFacts>) -> Verdict {
    let Some(d) = drive else {
        return Verdict::Nothing;
    };
    if d.waiting == WaitingCode::Elsewhere {
        return Verdict::Report(StepPause::Elsewhere);
    }
    if d.waiting != WaitingCode::None || !DRIVING.contains(&d.phase.as_str()) {
        return Verdict::Nothing;
    }
    if !d.controls {
        return Verdict::Report(StepPause::Unsupported);
    }
    if d.phase != "autopilot" {
        return Verdict::Report(StepPause::NotPausable);
    }
    Verdict::Pause
}

impl Driver {
    /// FR-50's fourth step, over one fleet. Every ticket step's `pause` is written again: the
    /// answer of this *Stop all*, or nothing.
    pub(crate) fn stop_drives(&self, io: &dyn EpicIo, orchestrator_id: &str) {
        let mut steps = Vec::new();
        io.with_fleet(orchestrator_id, &mut |f| {
            steps = f
                .steps
                .iter()
                .filter_map(|s| {
                    let t = s.step.ticket.as_ref()?;
                    Some((s.key.clone(), s.state, t.root.clone(), t.cohorte_id.clone()))
                })
                .collect();
            false
        });
        for (key, state, root, cohorte_id) in steps {
            let live = matches!(state, FleetStepState::Active | FleetStepState::Done);
            let pause = match cohorte_id.filter(|_| live) {
                None => None,
                Some(id) => match verdict(io.drive(&root, &id).as_ref()) {
                    Verdict::Nothing => None,
                    Verdict::Report(p) => Some(p),
                    Verdict::Pause => Some(match io.pause(&root, &id) {
                        Ok(()) => StepPause::Requested,
                        // Exit 4: another process took the drive meanwhile.
                        Err(e) if e.code == ErrorCode::CohorteDrivenElsewhere => {
                            StepPause::Elsewhere
                        }
                        Err(_) => StepPause::Failed,
                    }),
                },
            };
            io.with_fleet(orchestrator_id, &mut |f| {
                let Some(s) = f.steps.iter_mut().find(|s| s.key == key) else {
                    return false;
                };
                if s.cohorte.as_ref().and_then(|c| c.pause) == pause {
                    return false;
                }
                s.cohorte.get_or_insert_with(StepCohorte::default).pause = pause;
                true
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(phase: &str, waiting: WaitingCode, controls: bool) -> DriveFacts {
        DriveFacts {
            phase: phase.into(),
            waiting,
            controls,
        }
    }

    #[test]
    fn the_verdict_of_each_case_first_match_wins() {
        use StepPause::*;
        use WaitingCode as W;
        let cases = [
            (at("autopilot", W::None, true), Verdict::Pause),
            (
                at("autopilot", W::None, false),
                Verdict::Report(Unsupported),
            ),
            (at("framing", W::None, true), Verdict::Report(NotPausable)),
            (at("shipping", W::None, true), Verdict::Report(NotPausable)),
            (at("closing", W::None, true), Verdict::Report(NotPausable)),
            // 4.2 cannot pause anything: that it says first.
            (at("framing", W::None, false), Verdict::Report(Unsupported)),
            // Someone else's drive, whatever the CLI.
            (
                at("autopilot", W::Elsewhere, true),
                Verdict::Report(Elsewhere),
            ),
            (
                at("autopilot", W::Elsewhere, false),
                Verdict::Report(Elsewhere),
            ),
            // At rest on a person or on GitHub: nothing runs.
            (at("cp2", W::Checkpoint, true), Verdict::Nothing),
            (at("autopilot", W::Question, true), Verdict::Nothing),
            (at("framing", W::Lead, true), Verdict::Nothing),
            (at("pr", W::None, true), Verdict::Nothing),
            (at("acceptance", W::None, true), Verdict::Nothing),
        ];
        for (facts, want) in cases {
            assert_eq!(verdict(Some(&facts)), want, "{facts:?}");
        }
        assert_eq!(verdict(None), Verdict::Nothing, "no feature");
    }
}
