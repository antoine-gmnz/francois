// orchestrator-session §6 — the draft-card edits are LOCAL component state until
// Approve. Owned by OrchestratorView because both columns read them: the Fleet
// edits them, the Conductor's approval card sends them.

import { useCallback, useMemo, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import type { OrchestratorConfig, OrchestratorPlan } from '../../../contract/orchestrator-session';
import { orchestratorDecidePlan } from '../../lib/api';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import {
  addDraft,
  draftsFromPlan,
  draftsToEdits,
  draftsUnchanged,
  dropDraft,
  moveDraft,
  updateDraft,
  validateDrafts,
  type DraftProblem,
  type DraftStep,
} from './orchestrator';

export interface DraftPlan {
  drafts: DraftStep[];
  problem: DraftProblem | null;
  busy: boolean;
  error: string | null;
  /** Bumped by "Edit plan" — the Fleet focuses its first card on change. */
  editRequest: number;
  requestEdit: () => void;
  drop: (key: string) => void;
  move: (from: number, to: number) => void;
  update: (key: string, patch: Partial<Omit<DraftStep, 'key'>>) => void;
  add: () => void;
  decide: (decision: 'approve' | 'deny') => Promise<void>;
}

export function useDraftPlan(sessionId: SessionId, plan: OrchestratorPlan | null, config: OrchestratorConfig | undefined, spawnedTotal: number): DraftPlan {
  // Derived-from-props state: a new proposal (another plan id) resets the edits.
  const proposed = plan?.state === 'proposed' ? plan : null;
  const [owner, setOwner] = useState<string | null>(proposed?.id ?? null);
  const [drafts, setDrafts] = useState<DraftStep[]>(() => (proposed ? draftsFromPlan(proposed) : []));
  if ((proposed?.id ?? null) !== owner) {
    setOwner(proposed?.id ?? null);
    setDrafts(proposed ? draftsFromPlan(proposed) : []);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editRequest, setEditRequest] = useState(0);

  const problem = useMemo(
    () =>
      config
        ? validateDrafts(drafts, { scope: config.scope, maxSessions: config.limits.maxSessions, spawnedTotal })
        : { step: 0, message: 'Not an orchestrator.' },
    [drafts, config, spawnedTotal],
  );

  const decide = useCallback(
    async (decision: 'approve' | 'deny') => {
      if (!proposed || busy) return;
      if (decision === 'approve' && problem) return;
      setBusy(true);
      setError(null);
      const steps = decision === 'approve' && !draftsUnchanged(proposed, drafts) ? draftsToEdits(drafts) : undefined;
      const res = await orchestratorDecidePlan({ sessionId, planId: proposed.id, decision, ...(steps ? { steps } : {}) }).catch(() => null);
      setBusy(false);
      if (res?.ok) useOrchestratorStore.getState().apply(res.data);
      else setError(res ? res.error.message : 'Could not reach the core.');
    },
    [proposed, busy, problem, drafts, sessionId],
  );

  const firstScope = config?.scope[0] ?? '';
  return {
    drafts,
    problem,
    busy,
    error,
    editRequest,
    requestEdit: () => setEditRequest((n) => n + 1),
    drop: (key) => setDrafts((d) => dropDraft(d, key)),
    move: (from, to) => setDrafts((d) => moveDraft(d, from, to)),
    update: (key, patch) => setDrafts((d) => updateDraft(d, key, patch)),
    add: () => setDrafts((d) => addDraft(d, firstScope)),
    decide,
  };
}
