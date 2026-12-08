// orchestrator-session — the session header's orchestrator pieces (frames 60/61):
//   left   an `Orchestrator` tag with the flow glyph, then the state chip
//          (`Conducting · N sessions · mm:ss`, violet `Waiting on you · plan of N`)
//   right  `Pause fleet` / `Resume fleet`, then `Stop all` — only `Stop` while a
//          plan waits on the user (nothing is running to pause yet).

import { Workflow } from 'lucide-react';
import { useState } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { orchestratorSetPaused, orchestratorStopAll, sessionInterrupt } from '../../lib/api';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { headerChip } from './orchestrator';
import './orchestrator.css';
import { useChildren, useOrchestrator } from './useOrchestrator';

export function OrchestratorBadges({ session }: { session: SessionMeta }) {
  const { state } = useOrchestrator(session.id);
  const children = useChildren(session.id);
  const chip = headerChip(state, children);
  const ticking = chip.tone === 'running';
  const now = useElapsedClock(ticking);
  return (
    <>
      <span className="orch-tag" title="This session plans and spawns other sessions">
        <Workflow size={12} aria-hidden />
        Orchestrator
      </span>
      <span className={`session-header__state session-header__state--${chip.tone}`}>
        <StateIcon kind={chip.tone === 'idle' ? 'idle' : chip.tone} size={11} />
        {chip.label}
        {ticking && ` · ${formatElapsed(Math.max(0, now - session.startedAt))}`}
      </span>
    </>
  );
}

export function OrchestratorActions({ session }: { session: SessionMeta }) {
  const { state } = useOrchestrator(session.id);
  const [busy, setBusy] = useState<'pause' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const planWaiting = state?.plan?.state === 'proposed';

  const run = (kind: 'pause' | 'stop') => {
    if (!state) return;
    setBusy(kind);
    setError(null);
    const call =
      kind === 'pause'
        ? orchestratorSetPaused(session.id, !state.paused).then((res) => {
            if (res.ok) useOrchestratorStore.getState().apply(res.data);
            return res;
          })
        : orchestratorStopAll(session.id);
    void call
      .then((res) => {
        if (!res.ok) setError(res.error.message);
      })
      .catch(() => setError('Could not reach the core.'))
      .finally(() => setBusy(null));
  };

  if (planWaiting) {
    // Frame 61: only Stop remains — it interrupts the orchestrator's own turn, which withdraws the plan.
    return (
      <Button className="session-header__stop" title="interrupt the orchestrator · ⌃C" onClick={() => void sessionInterrupt(session.id)}>
        <Icon name="stop" size={12} className="session-header__stop-glyph" />
        Stop
      </Button>
    );
  }
  return (
    <>
      {error && (
        <span className="orch-header__error truncate" title={error}>
          {error}
        </span>
      )}
      <Button disabled={!state} busy={busy === 'pause'} onClick={() => run('pause')} title={state?.paused ? 'Let the scheduler spawn again' : 'Stop new spawns; running sessions continue'}>
        {state?.paused ? 'Resume fleet' : 'Pause fleet'}
      </Button>
      <Button className="session-header__stop" disabled={!state} busy={busy === 'stop'} onClick={() => run('stop')} title="Interrupt the orchestrator and every live session, and pause the fleet">
        <Icon name="stop" size={12} className="session-header__stop-glyph" />
        Stop all
      </Button>
    </>
  );
}
