// How a fleet's steps read — shared by the Fleet pane, the Conductor and the roster's conductor
// card, so the three never disagree on what a step is doing. A card joins the step's state with
// its child's live status: a child parked on an approval or a question is *needs you* whatever the
// step says. Cards are numbered by the fleet's one rule (./fleet-steps).

import type { SessionMeta } from '../../contract/common';
import type { FleetMeters, FleetState, FleetStep } from '../../contract/orchestrator';
import { fleetStepNumbers } from './fleet-steps';
import { ticketCardKind, ticketFeature, type CohorteRoots } from './fleet-ticket';

export type FleetCardKind = 'active' | 'needsYou' | 'done' | 'failed' | 'queued';
export type FleetAsk = 'approval' | 'question';

export interface FleetCard {
  key: string;
  /** 1-based painted position. */
  number: number;
  step: FleetStep;
  kind: FleetCardKind;
  ask: FleetAsk | null;
  /** The child session, or null before it exists / after it was removed. */
  child: SessionMeta | null;
}

/**
 * The DOM id of a step's card in the Fleet pane — the scroll target of the Conductor's *needs you*
 * step and of the timeline. From the step's key: a queued or failed step may have no session. Two
 * panes may show the same orchestrator, with the same ids: look it up with `findFleetCard`.
 */
export function fleetCardDomId(stepKey: string): string {
  return `fleet-step-${stepKey}`;
}

/** The step's card under `root`, if it is drawn there. */
export function findFleetCard(root: ParentNode | null, stepKey: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`#${CSS.escape(fleetCardDomId(stepKey))}`) ?? null;
}

/**
 * A ticket step reads its feature (`./fleet-ticket`); `roots` and `fleet` are what it reads it from.
 * A session step reads its child alone, as it always has.
 */
export function fleetCardKind(
  step: FleetStep,
  child: SessionMeta | undefined,
  ticket?: { roots?: CohorteRoots; fleet?: FleetState },
): { kind: FleetCardKind; ask: FleetAsk | null } {
  if (step.step.ticket) {
    const read = ticketCardKind(step, ticketFeature(step, ticket?.roots), ticket?.fleet);
    // The host's own approval or question still waits on you, whatever cohorte says.
    if (read.kind === 'active' && child?.status === 'awaiting_approval') return { kind: 'needsYou', ask: 'approval' };
    if (read.kind === 'active' && child?.status === 'awaiting_input') return { kind: 'needsYou', ask: 'question' };
    return read;
  }
  if (step.state === 'queued') return { kind: 'queued', ask: null };
  if (step.state === 'failed' || step.state === 'dropped') return { kind: 'failed', ask: null };
  if (child?.status === 'awaiting_approval') return { kind: 'needsYou', ask: 'approval' };
  if (child?.status === 'awaiting_input') return { kind: 'needsYou', ask: 'question' };
  return { kind: step.state === 'done' ? 'done' : 'active', ask: null };
}

export function fleetCards(fleet: FleetState | undefined, sessions: readonly SessionMeta[], roots?: CohorteRoots): FleetCard[] {
  if (!fleet) return [];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const numbers = fleetStepNumbers(fleet);
  const out: FleetCard[] = [];
  for (const step of fleet.steps) {
    const number = numbers.get(step.key);
    if (number === undefined) continue; // dropped
    const child = step.sessionId ? byId.get(step.sessionId) : undefined;
    out.push({ key: step.key, number, step, ...fleetCardKind(step, child, { roots, fleet }), child: child ?? null });
  }
  return out;
}

/**
 * The dependencies of `step` that will never finish — failed, dropped, or (`undefined`) unknown to
 * the fleet. Any of them keeps a queued step queued until *Start now* (orchestrator §10.10).
 */
export function stepDeadDeps(step: FleetStep, fleet: FleetState): (FleetStep | undefined)[] {
  return step.afterKeys
    .map((k) => fleet.steps.find((s) => s.key === k))
    .filter((d) => !d || d.state === 'failed' || d.state === 'dropped');
}

/** `950`, `12.3K`, `250K`, `1.2M`, `3M`. */
export function formatTokenCount(n: number): string {
  const trim = (v: number) => String(Math.round(v * 10) / 10);
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trim(n / 1_000)}K`;
  return String(Math.max(0, Math.round(n)));
}

const ratio = (a: number, b: number) => (b > 0 ? Math.min(1, Math.max(0, a / b)) : 0);

export const PARTIAL_USAGE_TITLE = "some sessions don't report usage";

/** *Tokens* `used / budget` — `~` and a tooltip when some child reports no usage (FR-17, §7.5). */
export function tokenMeter(m: FleetMeters): { text: string; fraction: number; title: string | null; reached: boolean } {
  const text = `${m.tokensPartial ? '~' : ''}${formatTokenCount(m.tokensUsed)} / ${formatTokenCount(m.tokenBudget)}`;
  return { text, fraction: ratio(m.tokensUsed, m.tokenBudget), title: m.tokensPartial ? PARTIAL_USAGE_TITLE : null, reached: m.tokensUsed >= m.tokenBudget };
}
