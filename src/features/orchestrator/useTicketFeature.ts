// jira-epic-cohorte FR-41 — the cohorte feature behind a ticket step, from the cohorte store (the root
// the step was filed in, its cohorte id). Undefined until filed and read.

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { FleetStep } from '../../../contract/orchestrator';
import { useCohorteStore } from '../../lib/cohorteStore';
import { ticketFeature } from '../../lib/fleet-ticket';

export function useTicketFeature(step: FleetStep): CohorteFeatureState | undefined {
  return useCohorteStore((s) => ticketFeature(step, s.roots));
}

/** The cohorte roots, for the selectors that join a fleet with its features. */
export function useCohorteRoots() {
  return useCohorteStore((s) => s.roots);
}
