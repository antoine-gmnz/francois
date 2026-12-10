// orchestrator FR-9/FR-10/FR-13, §8 "61" — the one owner of a pending plan's review state, shared
// by the Conductor's plan card and the PROPOSED PLAN pane (the host calls it once and hands it to
// both). The plan itself is store-driven: the card disappears when the next `fleet.update` clears
// `pending`, never because a button was clicked. The draft lives only here; only
// `orchestratorEditPlan` writes it, and it is discarded when `pending.requestId` changes or goes
// away. A new `fleet.update` for the SAME request (a meter tick, our own save) leaves it alone.

import { useCallback, useState } from 'react';
import type { AppError, SessionId } from '../../../contract/common';
import type { FleetMeters, OrchestratorConfig, PlanStep, SpawnPlan } from '../../../contract/orchestrator';
import { orchestratorDecide, orchestratorEditPlan } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import {
  addStep,
  draftFromPlan,
  dropStep,
  editStep,
  isDirty,
  moveStep,
  decideInput,
  saveFailure,
  toEditPlanInput,
  type PlanDraft,
  type PlanError,
  type StepPatch,
} from './plan-draft';


export interface PlanReview {
  orchestratorId: SessionId;
  pending: SpawnPlan | null;
  config: OrchestratorConfig | undefined;
  meters: FleetMeters | undefined;
  /** What the pane shows: the draft while editing, else the pending plan's steps. */
  steps: readonly (PlanStep & { key?: string })[];
  editing: boolean;
  dirty: boolean;
  canApprove: boolean;
  deciding: 'approve' | 'deny' | null;
  saving: boolean;
  /** A decide failure, shown on the card. */
  cardError: string | null;
  /** A save failure the core tied to no step. */
  paneError: string | null;
  /** 1-based step (as sent) → the core's refusal. */
  stepErrors: Readonly<Record<number, PlanError>>;
  approve: () => void;
  deny: (reason: string) => void;
  startEdit: () => void;
  revert: () => void;
  save: () => void;
  move: (from: number, to: number) => void;
  drop: (index: number) => void;
  add: () => void;
  edit: (index: number, patch: StepPatch) => void;
}

const NO_ERRORS: Readonly<Record<number, PlanError>> = {};

export function usePlanReview(orchestratorId: SessionId): PlanReview {
  const pending = useOrchestratorStore((s) => s.fleets[orchestratorId]?.pending ?? null);
  const meters = useOrchestratorStore((s) => s.fleets[orchestratorId]?.meters);
  const config = useOrchestratorStore((s) => s.configs[orchestratorId]);
  const projects = useStore((s) => s.projects);
  const mounted = useMounted();

  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [deciding, setDeciding] = useState<'approve' | 'deny' | null>(null);
  const [saving, setSaving] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [paneError, setPaneError] = useState<string | null>(null);
  const [stepErrors, setStepErrors] = useState<Readonly<Record<number, PlanError>>>(NO_ERRORS);

  // Keyed on the requestId STRING (adjusting state during render): every fleet.update carries a
  // fresh `pending` object, so keying on the object would wipe the draft on a meter tick.
  const requestId = pending?.requestId ?? null;
  const [reviewing, setReviewing] = useState(requestId);
  if (reviewing !== requestId) {
    setReviewing(requestId);
    setDraft(null);
    setDeciding(null);
    setSaving(false);
    setCardError(null);
    setPaneError(null);
    setStepErrors(NO_ERRORS);
  }
  const liveDraft = draft !== null && draft.requestId === requestId ? draft : null;

  const dirty = liveDraft !== null && pending !== null && isDirty(liveDraft, pending);
  const canApprove = pending !== null && !dirty && deciding === null && !saving;

  const reload = useCallback(() => void useOrchestratorStore.getState().hydrate(orchestratorId), [orchestratorId]);

  const decide = (decision: 'approve' | 'deny', reason?: string) => {
    if (!pending || deciding !== null) return;
    if (decision === 'approve' && !canApprove) return;
    setDeciding(decision);
    setCardError(null);
    const input = decideInput(pending.requestId, decision, reason);
    const fail = (error: AppError | null) => {
      if (!mounted.current) return;
      setDeciding(null);
      if (error?.code === 'ORCH_REQUEST_NOT_PENDING') reload();
      else setCardError(error?.message ?? 'Could not reach the app core');
    };
    // On success the busy state holds until fleet.update clears (or replaces) the request.
    void orchestratorDecide(input).then(
      (r) => {
        if (!r.ok) fail(r.error);
      },
      () => fail(null),
    );
  };

  const structural = (fn: (d: PlanDraft) => PlanDraft) => {
    setDraft((d) => (d ? fn(d) : d));
    setStepErrors(NO_ERRORS);
  };

  const save = () => {
    if (!liveDraft || !dirty || saving) return;
    setSaving(true);
    setPaneError(null);
    setStepErrors(NO_ERRORS);
    const fail = (error: AppError | null) => {
      if (!mounted.current) return;
      setSaving(false);
      const route = saveFailure(error);
      if (route.kind === 'gone') {
        setDraft(null);
        reload();
      } else if (route.kind === 'step') setStepErrors({ [route.error.step!]: route.error });
      else setPaneError(route.message);
    };
    void orchestratorEditPlan(toEditPlanInput(liveDraft)).then(
      (r) => {
        if (!r.ok) return fail(r.error);
        if (!mounted.current) return;
        setSaving(false);
        // Rebase onto what the core resolved; stay in edit mode, now clean.
        setDraft(draftFromPlan(r.data));
      },
      () => fail(null),
    );
  };

  return {
    orchestratorId,
    pending,
    config,
    meters,
    steps: liveDraft?.steps ?? pending?.steps ?? [],
    editing: liveDraft !== null,
    dirty,
    canApprove,
    deciding,
    saving,
    cardError,
    paneError,
    stepErrors,
    approve: () => decide('approve'),
    deny: (reason) => decide('deny', reason),
    startEdit: () => {
      if (pending && !liveDraft) setDraft(draftFromPlan(pending));
    },
    revert: () => {
      setDraft(null);
      setPaneError(null);
      setStepErrors(NO_ERRORS);
    },
    save,
    move: (from, to) => structural((d) => moveStep(d, from, to)),
    drop: (index) => structural((d) => dropStep(d, index)),
    add: () => structural((d) => addStep(d, { config, projects })),
    edit: (index, patch) => setDraft((d) => (d ? editStep(d, index, patch) : d)),
  };
}

