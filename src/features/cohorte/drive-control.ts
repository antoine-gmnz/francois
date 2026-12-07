// cohorte-drive-control — the drive controls of cohorte ≥ 4.3 (`autopilot <id>
// --pause|--cancel|--resume`) as pure data: whether a feature offers them and
// which buttons it shows.
//
// Pause asks the autopilot to stop at CP2 once the stage in flight ends; Cancel
// stops that stage now (its work is lost) and lands at CP2, so it takes two
// clicks; Resume only WITHDRAWS a pause that has not applied yet — once at CP2,
// the CP2 card's Continue is the way on.

import type { CohorteControlOp, CohorteFeatureState } from '../../../contract/cohorte-native-v4';

/** How long the armed "Stop the stage now" waits for its second click. */
export const CANCEL_ARM_MS = 5000;

export const PAUSE_REQUESTED_NOTICE = 'Pause requested — the autopilot stops at CP2 when this stage ends';
export const CANCEL_REQUESTED_NOTICE = 'Cancel requested — the stage in flight is being stopped, then CP2';

export type PendingOp = 'pause' | 'cancel' | null;

/**
 * What is pending on this drive. The status document's `control` is the source of truth (cohorte 4.3
 * after the pending-control change; `null` = nothing). Only when the document has no `control` key at
 * all (an older 4.3 build) does the window fall back to what the control command itself answered
 * (`rememberedPause`, kept in the store).
 */
export function pendingControl(state: CohorteFeatureState, rememberedPause: boolean): PendingOp {
  if (state.control !== undefined) return state.control?.action ?? null;
  return rememberedPause ? 'pause' : null;
}

/** A running autopilot that nothing blocks, printed by a CLI that has the controls (4.2.0 has not: no buttons). */
export function showsControls(state: CohorteFeatureState): boolean {
  return state.controls === true && state.feature.phase === 'autopilot' && state.waiting.code === 'none';
}

export interface ControlButton {
  op: CohorteControlOp;
  label: string;
  tier: 'secondary' | 'danger';
  /** cancel only: the first click armed it, the next one runs it */
  armed: boolean;
}

export interface ControlView {
  notice: string | null;
  buttons: ControlButton[];
}

/** What a click does: an unarmed Cancel only arms itself (CANCEL_ARM_MS); everything else runs. */
export function clickOutcome(b: ControlButton): 'arm' | 'run' {
  return b.op === 'cancel' && !b.armed ? 'arm' : 'run';
}

export function cancelLabel(armed: boolean): string {
  return armed ? 'Stop the stage now' : 'Cancel…';
}

/** `pending` from `pendingControl`. */
export function controlView(state: CohorteFeatureState, ui: { pending: PendingOp; cancelArmed: boolean }): ControlView | null {
  if (!showsControls(state)) return null;
  // Cohorte is already stopping the stage: nothing left to ask for.
  if (ui.pending === 'cancel') return { notice: CANCEL_REQUESTED_NOTICE, buttons: [] };
  const cancel: ControlButton = { op: 'cancel', label: cancelLabel(ui.cancelArmed), tier: 'danger', armed: ui.cancelArmed };
  if (ui.pending === 'pause') {
    return { notice: PAUSE_REQUESTED_NOTICE, buttons: [{ op: 'resume', label: 'Resume', tier: 'secondary', armed: false }, cancel] };
  }
  return { notice: null, buttons: [{ op: 'pause', label: 'Pause', tier: 'secondary', armed: false }, cancel] };
}
