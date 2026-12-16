// jira-epic-cohorte FR-43, FR-43a (brief 74b) — *Start now* (or *Try again*), *Retry* and *Drop* on
// one ticket step. *Start now* on an unmerged dependency takes two clicks: the first only asks, in the
// card; the second sends `acknowledgeUnmerged`. A refusal keeps the line of the hold it hit.

import { useState } from 'react';
import type { SessionId } from '../../../contract/common';
import type { FleetStep } from '../../../contract/orchestrator';
import { orchestratorDropStep, orchestratorRetryStep, orchestratorStartNow } from '../../lib/api';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { ticketRefusal, unmergedDeps } from './ticket-card-view';

export type TicketCommand = 'start' | 'retry' | 'drop';

export interface TicketCommands {
  pending: TicketCommand | null;
  /** The refusal's line, kept on the card. */
  refused: string | null;
  /** The dependencies the first click of *Start now* found unmerged: the card asks (null = no ask). */
  asking: string[] | null;
  start: () => void;
  startWithout: () => void;
  keepWaiting: () => void;
  retry: () => void;
  drop: () => void;
}

export function useTicketCommand(orchestratorId: SessionId, step: FleetStep): TicketCommands {
  const [pending, setPending] = useState<TicketCommand | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);

  const run = async (which: TicketCommand, acknowledgeUnmerged = false) => {
    if (pending) return;
    setPending(which);
    setRefused(null);
    const input = { orchestratorId, stepKey: step.key, ...(acknowledgeUnmerged ? { acknowledgeUnmerged: true } : {}) };
    const call = which === 'start' ? () => orchestratorStartNow(input) : which === 'retry' ? () => orchestratorRetryStep(input) : () => orchestratorDropStep(input);
    const store = useOrchestratorStore.getState();
    const res = await store.runFleetCommand(orchestratorId, call);
    setPending(null);
    if (res.ok) return setAsking(null);
    const fleet = useOrchestratorStore.getState().fleets[orchestratorId];
    const refusal = fleet ? ticketRefusal(res.error, fleet.meters) : { kind: 'line' as const, text: res.error.message };
    // The view was stale: the core says a dependency is not merged, so the card asks now.
    if (refusal.kind === 'unmerged') return setAsking(fleet ? unmergedDeps(step, fleet) : []);
    setRefused(refusal.text);
  };

  const start = () => {
    const fleet = useOrchestratorStore.getState().fleets[orchestratorId];
    const unmerged = fleet ? unmergedDeps(step, fleet) : [];
    if (unmerged.length > 0) {
      setRefused(null);
      setAsking(unmerged);
      return;
    }
    void run('start');
  };

  return {
    pending,
    refused,
    asking,
    start,
    startWithout: () => void run('start', true),
    keepWaiting: () => setAsking(null),
    retry: () => void run('retry'),
    drop: () => void run('drop'),
  };
}
