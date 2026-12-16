// jira-epic-cohorte FR-41 – FR-45 (FRAN-112) — how a TICKET step reads, for every surface that
// reads a fleet (the Fleet pane, its strip, the Conductor, the roster's tree and NEEDS YOU). A ticket
// step's state is cohorte's (FR-7): the card follows the feature, never its host's turns. A session
// step never comes here, so session fleets read exactly as before.
//
// Two rules decide *needs you*: an active ticket whose feature waits on a person (the code table
// below, exhaustive so a new code does not compile), and a queued one held by its CP0 alone once
// every dependency is merged (brief 74b: it leaves the queue for the CP0 card of 74a). A merged
// step never needs you again (FR-8): CP2 after a merge and CP4 stay on the merged card.

import type { CohorteFeatureState, CohorteWaitingCode } from '../../contract/cohorte-native-v4';
import type { FleetState, FleetStep } from '../../contract/orchestrator';
import { pathKey } from './path';

export type FleetAskKind = 'approval' | 'question';

/** What the cohorte store holds per root: enough to find a ticket's feature. */
export type CohorteRoots = Readonly<Record<string, { features: Readonly<Record<string, CohorteFeatureState>> } | undefined>>;

export function isTicketStep(step: FleetStep): boolean {
  return step.step.ticket !== undefined;
}

/** The feature cohorte drives for this ticket step, once filed and read. */
export function ticketFeature(step: FleetStep, roots: CohorteRoots | undefined): CohorteFeatureState | undefined {
  const t = step.step.ticket;
  if (!t?.cohorteId || !roots) return undefined;
  return rootOf(roots, t.root)?.features[t.cohorteId];
}

/**
 * The store keys a root by the path detection returned; the core wrote the step's root itself. Same
 * string first, then the same path by `pathKey` (separators, a Windows drive's case), as the core's
 * `same_root` compares them.
 */
function rootOf(roots: CohorteRoots, root: string): CohorteRoots[string] {
  const exact = roots[root];
  if (exact) return exact;
  const want = pathKey(root);
  const key = Object.keys(roots).find((k) => pathKey(k) === want);
  return key === undefined ? undefined : roots[key];
}

/** Which waits are the person's to answer, and how the glyph reads them. */
export const WAITING_ASK: Record<CohorteWaitingCode, FleetAskKind | null> = {
  none: null,
  lead: 'question',
  checkpoint: 'approval',
  question: 'question',
  person: 'approval',
  // Driven by cohorte ui or another terminal: the card says so, untinted (brief 74a).
  elsewhere: null,
  // The projection makes a failed feature a failed step (§4.3 row 6).
  error: null,
};

const depsMerged = (step: FleetStep, fleet: Pick<FleetState, 'steps'>): boolean =>
  step.afterKeys.every((k) => fleet.steps.find((s) => s.key === k)?.state === 'done');

/** A queued ticket that only its CP0 holds back: the user's yes would start it (FR-45). */
export function cp0Ready(step: FleetStep, fleet: Pick<FleetState, 'steps'>): boolean {
  return step.state === 'queued' && step.cohorte?.hold === 'cp0' && depsMerged(step, fleet);
}

/** *N tickets wait for your yes* (FR-45). */
export function cp0ReadyCount(fleet: FleetState | undefined): number {
  return fleet ? fleet.steps.filter((s) => isTicketStep(s) && cp0Ready(s, fleet)).length : 0;
}

export type TicketCardKind = 'active' | 'needsYou' | 'done' | 'failed' | 'queued';

export function ticketCardKind(
  step: FleetStep,
  feature: CohorteFeatureState | undefined,
  fleet: Pick<FleetState, 'steps'> | undefined,
): { kind: TicketCardKind; ask: FleetAskKind | null } {
  switch (step.state) {
    case 'queued':
      return fleet && cp0Ready(step, fleet) ? { kind: 'needsYou', ask: 'approval' } : { kind: 'queued', ask: null };
    case 'failed':
    case 'dropped':
      return { kind: 'failed', ask: null };
    case 'done':
      return { kind: 'done', ask: null };
    case 'active': {
      // FR-48: the core's reading of GitHub wins over cohorte's own `pullRequest`; a PR closed without
      // a merge is no merge to answer, Francois decides nothing and the card says so.
      if (step.cohorte?.pr?.state === 'CLOSED') return { kind: 'active', ask: null };
      const ask = feature ? WAITING_ASK[feature.waiting.code] : null;
      return ask ? { kind: 'needsYou', ask } : { kind: 'active', ask: null };
    }
  }
}
