// orchestrator-session FR-17 — the Tokens meter's popover: the three limits as
// steppers, sent with `orchestrator_updateLimits`. Raising any limit resumes
// scheduling; lowering one below current usage is accepted and only stops new
// spawns (decision 2026-08-19 · ui).

import { useRef, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import { ORCHESTRATOR_MAX_PARALLEL, ORCHESTRATOR_MAX_SESSIONS, type OrchestratorLimits } from '../../../contract/orchestrator-session';
import { orchestratorUpdateLimits } from '../../lib/api';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { Button } from '../../ui/Button';
import { LimitStepper } from './LimitStepper';
import { formatTokens, limitsError, stepInRange, stepTokenBudget } from './orchestrator';

export function LimitsPopover({ sessionId, limits, onClose }: { sessionId: SessionId; limits: OrchestratorLimits; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<OrchestratorLimits>(limits);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDismiss(ref, { onEscape: onClose, onOutsideClick: onClose });
  const invalid = limitsError(draft);

  const save = () => {
    if (invalid) return;
    setBusy(true);
    setError(null);
    void orchestratorUpdateLimits(sessionId, draft)
      .then((res) => {
        if (res.ok) {
          useOrchestratorStore.getState().apply(res.data);
          onClose();
        } else setError(res.error.message);
      })
      .catch(() => setError('Could not reach the core.'))
      .finally(() => setBusy(false));
  };

  return (
    <div ref={ref} className="orch-limits" role="dialog" aria-label="Orchestrator limits">
      <div className="orch-limits__grid">
        <LimitStepper
          label="Max in parallel"
          value={String(draft.maxParallel)}
          onStep={(d) => setDraft((l) => ({ ...l, maxParallel: stepInRange(l.maxParallel, d, ORCHESTRATOR_MAX_PARALLEL) }))}
        />
        <LimitStepper
          label="Max sessions"
          value={String(draft.maxSessions)}
          onStep={(d) => setDraft((l) => ({ ...l, maxSessions: stepInRange(l.maxSessions, d, ORCHESTRATOR_MAX_SESSIONS) }))}
        />
        <LimitStepper
          label="Token budget"
          value={draft.tokenBudget === null ? '—' : formatTokens(draft.tokenBudget)}
          onStep={(d) => setDraft((l) => ({ ...l, tokenBudget: stepTokenBudget(l.tokenBudget, d) }))}
        />
      </div>
      <div className="orch-limits__note">Lowering a limit never stops a running session — it only holds back new ones.</div>
      {(invalid || error) && <div className="orch-limits__error">{error ?? invalid}</div>}
      <div className="orch-limits__actions">
        <Button size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={invalid !== null} busy={busy} onClick={save}>
          Save limits
        </Button>
      </div>
    </div>
  );
}
