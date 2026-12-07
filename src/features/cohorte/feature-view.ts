// cohorte-native-v4 FR-34 — the feature view's phase strip and drive tail.

import type { CohorteDrive } from '../../../contract/cohorte-native-v4';

/** Cohorte's own phases in the order a feature moves through them. */
export const PHASES = ['provisioning', 'framing', 'freezing', 'autopilot', 'building', 'checkpoint', 'pr', 'merging', 'closing', 'done'] as const;

export type StepState = 'done' | 'live' | 'todo';
export interface PhaseStep {
  id: string;
  state: StepState;
}

export interface PhaseStrip {
  steps: PhaseStep[];
  /** `failed` / `abandoned` end the strip; an unknown future phase leaves every step `todo`. */
  terminal: 'failed' | 'abandoned' | null;
}

export function phaseStrip(phase: string): PhaseStrip {
  const terminal = phase === 'failed' || phase === 'abandoned' ? phase : null;
  const at = PHASES.indexOf(phase as (typeof PHASES)[number]);
  const steps = PHASES.map((id, i): PhaseStep => ({
    id,
    // `done` is the last step: reaching it completes the strip rather than leaving it "live".
    state: at < 0 ? 'todo' : phase === 'done' || i < at ? 'done' : i === at ? 'live' : 'todo',
  }));
  return { steps, terminal };
}

export const DRIVE_TAIL_MAX = 20;

/** The last lines of the drive's log, oldest first (the core already caps it; this guards the view). */
export function driveTail(drive: CohorteDrive | null, max = DRIVE_TAIL_MAX): string[] {
  return drive ? drive.tail.slice(-max) : [];
}

/** Keys of a focused waiting card (gate-keys reuse): Enter = primary action, Esc = blur; typing is never intercepted. */
export function cardKey(key: string, ctx: { targetIsCard: boolean; repeat: boolean }): 'primary' | 'blur' | null {
  if (ctx.repeat || !ctx.targetIsCard) return null;
  if (key === 'Enter') return 'primary';
  if (key === 'Escape') return 'blur';
  return null;
}
