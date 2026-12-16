// jira-epic-cohorte FR-38, FR-39, brief §73b — the pure half of the CP0 sitting: once an epic's order
// is approved, the core files its tickets and each waits at cohorte's CP0. The sitting opens cohorte's
// own confirmation for them **one at a time, in plan order**, in the existing strip.
//
// What it never does: answer. There is deliberately no function here from a prompt to a reply, and
// this module imports nothing that writes to a confirmation PTY — the only write path stays the
// strip's typed field (cohorte-native-v4 FR-16, confirm-guard.test.ts). A ticket moves on only when
// cohorte itself exits 0 on **its** confirmation; anything else — Esc, *Stop here*, the idle timeout,
// a refusal, a non-zero exit, another confirmation on the root — ends the sitting. What was answered
// stays answered; the others wait at CP0, each on its own card (FRAN-112).

import type { AppError } from '../../contract/common';
import type { FleetStep } from '../../contract/orchestrator';
import { isConfirmBusy } from './confirm-lock';

export interface SittingState {
  orchestratorId: string;
  /** The accepted plan it sits for: its steps only. */
  requestId: string;
  /** Step keys cohorte confirmed during this sitting, in order. */
  answered: string[];
  /** The ticket being asked; `confirmId` once cohorte's confirmation started. */
  current: { stepKey: string; confirmId: string } | null;
  ended: null | 'stopped' | 'refused' | 'failed' | 'done';
  /** Why a start failed (`ended: 'failed'`). */
  error?: string;
}

export function beginSitting(orchestratorId: string, requestId: string): SittingState {
  return { orchestratorId, requestId, answered: [], current: null, ended: null };
}

/**
 * `ask`: filed, queued and waiting at CP0 in `validate` (what the core files). `filing`: the core has
 * not filed it yet. `skip`: nothing to ask here — already past CP0 (adopted), held for another
 * reason (its card says it), not filed after an error, not a ticket step.
 */
export function classify(step: FleetStep): 'ask' | 'filing' | 'skip' {
  const t = step.step.ticket;
  if (!t || step.state !== 'queued') return 'skip';
  const c = step.cohorte;
  if (t.cohorteId === undefined) {
    const failed = c?.holdError !== undefined || (c?.hold !== undefined && c.hold !== 'notFiled');
    return failed ? 'skip' : 'filing';
  }
  // Filed, but cohorte's documents have not been projected onto it yet: still on its way.
  if (!c || c.status === null) return 'filing';
  return c.hold === 'cp0' && c.status === 'validate' ? 'ask' : 'skip';
}

const ofPlan = (s: SittingState, steps: readonly FleetStep[]) => steps.filter((x) => x.requestId === s.requestId && x.step.ticket !== undefined);

export type SittingNext = { kind: 'ask'; step: FleetStep } | { kind: 'wait' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'idle' };

/** What to do now: ask the next ticket, wait for the core to file one, or nothing. */
export function nextAction(s: SittingState, steps: readonly FleetStep[]): SittingNext {
  if (s.ended !== null) return { kind: 'idle' };
  if (s.current !== null) return { kind: 'busy' };
  const mine = ofPlan(s, steps);
  // The approval's fleet.update has not arrived yet: its steps are on their way, not missing.
  if (mine.length === 0) return { kind: 'wait' };
  for (const step of mine) {
    if (s.answered.includes(step.key)) continue;
    const c = classify(step);
    if (c === 'ask') return { kind: 'ask', step };
    if (c === 'filing') return { kind: 'wait' };
  }
  return { kind: 'done' };
}

/** cohorte's confirmation for `stepKey` started as `confirmId`. */
export function started(s: SittingState, stepKey: string, confirmId: string): SittingState {
  return { ...s, current: { stepKey, confirmId } };
}

/** Opening it failed. A root busy with another confirmation only waits (FR-40): never a failure. */
export function startFailed(s: SittingState, error: AppError): SittingState {
  if (isConfirmBusy(error)) return s;
  return { ...s, current: null, ended: 'failed', error: error.message };
}

/**
 * The root's open confirmation changed. Exit 0 on ours: that ticket is answered, the next may come.
 * A non-zero exit: refused, the strip keeps cohorte's output. Gone, or someone else's: stopped.
 */
export function confirmed(s: SittingState, open: { confirmId: string; exitCode: number | null } | undefined): SittingState {
  if (s.current === null || s.ended !== null) return s;
  if (!open || open.confirmId !== s.current.confirmId) return { ...s, current: null, ended: 'stopped' };
  if (open.exitCode === null) return s;
  if (open.exitCode === 0) return { ...s, answered: [...s.answered, s.current.stepKey], current: null };
  return { ...s, current: null, ended: 'refused' };
}

/** The user stops it (*Stop here*, Esc) before cohorte asked anything. */
export function stopSitting(s: SittingState): SittingState {
  return s.ended === null ? { ...s, current: null, ended: 'stopped' } : s;
}

export function finish(s: SittingState): SittingState {
  return s.ended === null ? { ...s, ended: 'done' } : s;
}

export interface SittingRow {
  stepKey: string;
  key: string;
  name: string;
  state: 'confirmed' | 'now' | 'waits';
}

/** One line per ticket the sitting is about: answered here, being asked, or still to come. */
export function sittingRows(s: SittingState, steps: readonly FleetStep[]): SittingRow[] {
  return ofPlan(s, steps).flatMap((step): SittingRow[] => {
    const answered = s.answered.includes(step.key);
    const now = s.current?.stepKey === step.key;
    if (!answered && !now && classify(step) === 'skip') return [];
    return [{ stepKey: step.key, key: step.step.ticket!.ref.key, name: step.step.name, state: answered ? 'confirmed' : now ? 'now' : 'waits' }];
  });
}

/** `3 of 5`: the place of the ticket being asked, else how many were confirmed. */
export function sittingHead(rows: readonly SittingRow[]): string {
  const now = rows.findIndex((r) => r.state === 'now');
  const n = now >= 0 ? now + 1 : rows.filter((r) => r.state === 'confirmed').length;
  return `${n} of ${rows.length}`;
}

/** What closes the card once the sitting is over. */
export function sittingEndLine(s: SittingState, rows: readonly SittingRow[]): string | null {
  const waiting = rows.filter((r) => r.state !== 'confirmed').length;
  const rest = waiting === 0 ? '' : ` ${waiting} ${waiting === 1 ? 'waits' : 'wait'} at CP0, each on its card.`;
  switch (s.ended) {
    case 'done':
      if (!rows.some((r) => r.state === 'confirmed')) return 'No ticket of this order waits for its CP0 here.';
      return 'Every ticket is confirmed. They start as slots free up and what they wait on is merged.';
    case 'stopped':
      return `Stopped.${rest}`;
    case 'refused':
      return `cohorte did not move this ticket.${rest}`;
    case 'failed':
      return `Couldn't open cohorte's confirmation: ${s.error ?? 'unknown error'}.${rest}`;
    default:
      return null;
  }
}

/**
 * FR-38/FR-39: approving an epic's order starts a sitting — unless *A Jira ticket in To Do counts as
 * validated* is off (bridge FR-23): the tickets then wait for their CP0 on their cards or in cohorte.
 * Settings that could not be read start no sitting: the tickets wait on their cards.
 */
export function sitsAfterApproval(steps: readonly { ticket?: unknown }[], settings: { todoCountsAsValidated: boolean } | null): boolean {
  return steps.some((s) => s.ticket !== undefined) && settings?.todoCountsAsValidated === true;
}
