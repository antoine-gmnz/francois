// orchestrator FR-9/FR-10/FR-13, §8 "61" — the one owner of a pending plan's review state, shared
// by the Conductor's plan card and the PROPOSED PLAN pane (the host calls it once and hands it to
// both). The plan itself is store-driven: the card disappears when `pending` leaves the store —
// the next `fleet.update`, or the core accepting our decision (`markDecided` strips it so a stale
// `fleet.update` can never bring it back) — never merely because a button was clicked. The draft lives only here; only
// `orchestratorEditPlan` writes it, and it is discarded when `pending.requestId` changes or goes
// away. A new `fleet.update` for the SAME request (a meter tick, our own save) leaves it alone.
//
// The card's deny form (`denying`, `reason`) lives here too, not in the card: the host may move
// the card between the transcript row and the pinned slot, and a remount must never lose a
// half-typed reason. While a Save is in flight every draft mutation is a no-op (the pane disables
// its controls too), and the core's answer is rebased onto the draft by position (`rebaseDraft`)
// so an open step editor stays on its step.

import { useCallback, useState } from 'react';
import type { AppError, SessionId } from '../../../contract/common';
import type { EpicSnapshotChild } from '../../../contract/jira-epic-cohorte';
import type { FleetMeters, FleetStep, OrchestratorConfig, PlanStep, SpawnPlan } from '../../../contract/orchestrator';
import type { JiraCohorteSettings } from '../../../contract/jira-cohorte-bridge';
import { jiraCohorteSettings, orchestratorDecide, orchestratorEditPlan } from '../../lib/api';
import { sitsAfterApproval } from '../../lib/cp0-sitting';
import { useCp0SittingStore } from '../../lib/cp0SittingStore';
import { useJiraStore } from '../../lib/jiraStore';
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
  rebaseDraft,
  saveFailure,
  toEditPlanInput,
  type PlanDraft,
  type PlanError,
  type StepPatch,
} from './plan-draft';
import { addTicketStep, setAfter } from './ticket-plan';


export interface PlanReview {
  orchestratorId: SessionId;
  pending: SpawnPlan | null;
  config: OrchestratorConfig | undefined;
  meters: FleetMeters | undefined;
  /** The fleet's accepted steps: an epic's *Add a ticket* leaves out the tickets they hold. */
  fleetSteps: readonly FleetStep[];
  /** What the pane shows: the draft while editing, else the pending plan's steps. */
  steps: readonly (PlanStep & { key?: string })[];
  editing: boolean;
  dirty: boolean;
  canApprove: boolean;
  /** The card's deny form is open. */
  denying: boolean;
  /** The deny reason being typed. */
  reason: string;
  setDenying: (open: boolean) => void;
  setReason: (reason: string) => void;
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
  /** jira-epic-cohorte FR-37: a step's `after`, earlier steps only. */
  setAfter: (index: number, after: readonly number[]) => void;
  /** jira-epic-cohorte FR-37: a takeable ticket of the epic joins the order, last. */
  addTicket: (child: EpicSnapshotChild) => void;
}

const NO_STEPS: readonly FleetStep[] = [];

const NO_ERRORS: Readonly<Record<number, PlanError>> = {};

export function usePlanReview(orchestratorId: SessionId): PlanReview {
  const pending = useOrchestratorStore((s) => s.fleets[orchestratorId]?.pending ?? null);
  const meters = useOrchestratorStore((s) => s.fleets[orchestratorId]?.meters);
  const fleetSteps = useOrchestratorStore((s) => s.fleets[orchestratorId]?.steps ?? NO_STEPS);
  const config = useOrchestratorStore((s) => s.configs[orchestratorId]);
  const projects = useStore((s) => s.projects);
  const mounted = useMounted();

  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [deciding, setDeciding] = useState<'approve' | 'deny' | null>(null);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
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
    setDenying(false);
    setReason('');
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
    // Decided (or already decided): a stale fleet.update must never bring it back. Marked before
    // any mounted check — the store outlives this view.
    const decided = () => useOrchestratorStore.getState().markDecided(orchestratorId, input.requestId);
    const fail = (error: AppError | null) => {
      if (error?.code === 'ORCH_REQUEST_NOT_PENDING') decided();
      if (!mounted.current) return;
      setDeciding(null);
      if (error?.code === 'ORCH_REQUEST_NOT_PENDING') reload();
      else setCardError(error?.message ?? 'Could not reach the app core');
    };
    // On success the store drops the request (markDecided), which unmounts the card.
    void orchestratorDecide(input).then(
      (r) => {
        if (!r.ok) return fail(r.error);
        decided();
        // jira-epic-cohorte FR-38/FR-39: an epic's order approved here starts its CP0 sitting — read
        // the bridge's settings first when this window has not yet, never assume them.
        if (decision === 'approve' && pending.steps.some((s) => s.ticket)) {
          const sit = (settings: JiraCohorteSettings | null) => {
            if (sitsAfterApproval(pending.steps, settings)) useCp0SittingStore.getState().begin(orchestratorId, input.requestId);
          };
          const known = useJiraStore.getState().cohorte;
          if (known) sit(known);
          else
            void jiraCohorteSettings().then(
              (res) => {
                if (res.ok) useJiraStore.getState().setCohorte(res.data);
                sit(res.ok ? res.data : null);
              },
              () => {},
            );
        }
      },
      () => fail(null),
    );
  };

  // While Save is in flight the draft is frozen: an edit made now would be overwritten by the
  // core's answer (and never sent).
  const structural = (fn: (d: PlanDraft) => PlanDraft) => {
    if (saving) return;
    setDraft((d) => (d ? fn(d) : d));
    setStepErrors(NO_ERRORS);
  };

  const save = () => {
    if (!liveDraft || !dirty || saving) return;
    setSaving(true);
    setPaneError(null);
    setStepErrors(NO_ERRORS);
    const requestId = liveDraft.requestId;
    const fail = (error: AppError | null) => {
      const route = saveFailure(error);
      // Already decided: the same signal as a decide answered NOT_PENDING (marked before any mounted check).
      if (route.kind === 'gone') useOrchestratorStore.getState().markDecided(orchestratorId, requestId);
      if (!mounted.current) return;
      setSaving(false);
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
        // Rebase onto what the core resolved, keys kept by position; stay in edit mode, now clean.
        setDraft((d) => (d && d.requestId === r.data.requestId ? rebaseDraft(d, r.data) : draftFromPlan(r.data)));
      },
      () => fail(null),
    );
  };

  return {
    orchestratorId,
    pending,
    config,
    meters,
    fleetSteps,
    steps: liveDraft?.steps ?? pending?.steps ?? [],
    editing: liveDraft !== null,
    dirty,
    canApprove,
    denying,
    reason,
    setDenying,
    setReason,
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
      if (saving) return;
      setDraft(null);
      setPaneError(null);
      setStepErrors(NO_ERRORS);
    },
    save,
    move: (from, to) => structural((d) => moveStep(d, from, to)),
    drop: (index) => structural((d) => dropStep(d, index)),
    add: () => structural((d) => addStep(d, { config, projects })),
    edit: (index, patch) => {
      if (!saving) setDraft((d) => (d ? editStep(d, index, patch) : d));
    },
    setAfter: (index, after) => structural((d) => setAfter(d, index, after)),
    addTicket: (child) => structural((d) => addTicketStep(d, child, projects)),
  };
}

