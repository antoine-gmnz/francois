// *Start now* and *Drop* on one step of the fleet: one at a time, the refusal kept on the card that
// asked. The meters a refusal quotes are read when it lands, so a card that shows them nowhere
// else need not re-render when they move.

import { useState } from 'react';
import type { SessionId } from '../../../contract/common';
import { orchestratorDropStep, orchestratorStartNow } from '../../lib/api';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { startNowRefusal } from './fleet-view';

export type StepCommand = 'start' | 'drop';

export interface StepCommands {
  pending: StepCommand | null;
  error: string | null;
  run: (which: StepCommand) => Promise<void>;
}

export function useStepCommand(orchestratorId: SessionId, stepKey: string): StepCommands {
  const [pending, setPending] = useState<StepCommand | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (which: StepCommand) => {
    if (pending) return;
    setPending(which);
    setError(null);
    const input = { orchestratorId, stepKey };
    const call = which === 'start' ? () => orchestratorStartNow(input) : () => orchestratorDropStep(input);
    const res = await useOrchestratorStore.getState().runFleetCommand(orchestratorId, call);
    setPending(null);
    if (res.ok) return;
    const meters = useOrchestratorStore.getState().fleets[orchestratorId]?.meters;
    setError(which === 'start' && meters ? startNowRefusal(res.error, meters) : res.error.message);
  };

  return { pending, error, run };
}
