// jira-epic-cohorte FR-38, FR-40 — drives the CP0 sitting of one epic orchestrator: opens cohorte's
// confirmation for the next ticket (one at a time, plan order), follows it, and stops on anything but
// cohorte's own exit 0. It **opens** confirmations; it never writes to one — what reaches the PTY is
// only what the user types in the strip (cohorte-native-v4 FR-16). The rules are in cp0-sitting.ts.
//
// In src/app because it joins the orchestrator's fleet and cohorte's confirmation lifecycle.

import { useEffect, useRef } from 'react';
import type { FleetStep } from '../../contract/orchestrator';
import { closeConfirm, startConfirm } from '../features/cohorte/actions';
import { useCohorteStore } from '../lib/cohorteStore';
import { confirmLock } from '../lib/confirm-lock';
import { confirmed, finish, nextAction, startFailed, started, type SittingNext, type SittingState } from '../lib/cp0-sitting';
import { useCp0SittingStore } from '../lib/cp0SittingStore';
import { useOrchestratorStore } from '../lib/orchestratorStore';

const NO_STEPS: readonly FleetStep[] = [];

export interface Cp0SittingView {
  sitting: SittingState | undefined;
  steps: readonly FleetStep[];
  next: SittingNext;
  /** The root the current or next ticket is asked on. */
  root: string | null;
  /** Another confirmation holds that root (FR-40): its Jira key, else cohorte's id. */
  lockedBy: string | null;
}

export function useCp0Sitting(orchestratorId: string): Cp0SittingView {
  const sitting = useCp0SittingStore((s) => s.sittings[orchestratorId]);
  const update = useCp0SittingStore((s) => s.update);
  const steps = useOrchestratorStore((s) => s.fleets[orchestratorId]?.steps ?? NO_STEPS);
  const confirms = useCohorteStore((s) => s.confirms);
  const next: SittingNext = sitting ? nextAction(sitting, steps) : { kind: 'idle' };

  const currentStep = sitting?.current ? steps.find((x) => x.key === sitting.current!.stepKey) : undefined;
  const askStep = next.kind === 'ask' ? next.step : null;
  const root = (currentStep ?? askStep)?.step.ticket?.root ?? null;
  const open = root ? confirms[root] : undefined;

  // Follow the open confirmation of the ticket being asked.
  const currentId = sitting?.current?.confirmId ?? null;
  useEffect(() => {
    if (currentId === null || !currentStep) return;
    update(orchestratorId, (s) => confirmed(s, open && { confirmId: open.confirmId, exitCode: open.exitCode }));
  }, [orchestratorId, update, currentId, currentStep, open]);

  // FR-40: another confirmation is open on the root — the sitting waits, and says why.
  const askId = askStep?.step.ticket?.cohorteId ?? null;
  const lock = askStep && root && askId ? confirmLock(open, askId) : null;
  const lockedBy = lock ? (steps.find((x) => x.step.ticket?.cohorteId === lock.ticket)?.step.ticket?.ref.key ?? lock.ticket) : null;

  // Open cohorte's confirmation for the next ticket. Opening is not answering: the field is empty.
  const starting = useRef(false);
  const askKey = askStep?.key ?? null;
  useEffect(() => {
    if (askKey === null || root === null || askId === null || lockedBy !== null || starting.current) return;
    starting.current = true;
    void startConfirm(root, { kind: 'cp0', ticket: askId, to: 'backlog' }).then((err) => {
      starting.current = false;
      if (err) return update(orchestratorId, (s) => startFailed(s, err));
      // Stopped (or closed) while it was opening: nothing is left running unseen.
      const now = useCp0SittingStore.getState().sittings[orchestratorId];
      if (!now || now.ended !== null) return closeConfirm(root);
      const c = useCohorteStore.getState().confirms[root];
      if (c) update(orchestratorId, (s) => (s.current === null && s.ended === null ? started(s, askKey, c.confirmId) : s));
    });
  }, [orchestratorId, update, askKey, root, askId, lockedBy]);

  const done = next.kind === 'done';
  useEffect(() => {
    if (done) update(orchestratorId, finish);
  }, [done, orchestratorId, update]);

  return { sitting, steps, next, root, lockedBy };
}
