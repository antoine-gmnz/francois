// cohorte-native-v4 FR-34 — Cohorte's phases, the drive tail and a card's keys.

import type { CohorteDrive } from '../../../contract/cohorte-native-v4';

/** Cohorte's own phases in the order a feature moves through them. */
export const PHASES = ['provisioning', 'framing', 'cp1', 'freezing', 'autopilot', 'cp2', 'cp3', 'shipping', 'pr', 'merging', 'closing', 'done'] as const;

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
