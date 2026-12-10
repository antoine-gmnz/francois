// orchestrator FR-20 / §8 "60" — the ONE numbering rule for a fleet's steps. The Fleet pane's
// cards and the roster's `via <orchestrator> · step n` both read it, so the two never disagree.
//
// A step's number is its painted position among the fleet's NON-dropped steps, in fleet order
// (plan order, requests in acceptance order) — not `FleetStep.index`, which restarts at 1 for
// every accepted plan and counts dropped steps.

import type { SessionId } from '../../contract/common';
import type { FleetState } from '../../contract/orchestrator';

/** Step key → its 1-based painted number. A dropped step has none. */
export function fleetStepNumbers(fleet: FleetState | undefined): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  if (!fleet) return out;
  for (const s of fleet.steps) if (s.state !== 'dropped') out.set(s.key, out.size + 1);
  return out;
}

/** The painted number of the step that started `sessionId`, if any. */
export function fleetStepNumberOf(fleet: FleetState | undefined, sessionId: SessionId): number | undefined {
  const step = fleet?.steps.find((s) => s.sessionId === sessionId);
  return step === undefined ? undefined : fleetStepNumbers(fleet).get(step.key);
}
