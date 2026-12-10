// orchestrator FR-26, §8 "61" — the SESSION tab of an orchestrator: the **Conductor** (left, fixed
// 452px: the ordinary transcript + composer, reused through ConversationView's generic slots) and
// a right column that takes the rest — PROPOSED PLAN while a plan is pending, otherwise the Fleet
// slot (FleetPlaceholder until FRAN-25 drops in the real Fleet pane with the same props).
//
// Lives in src/app because it composes two features (conversation + orchestrator) — app is the
// composition layer; a feature importing another is the cross-feature ratchet.
//
// One review owner (usePlanReview) feeds both the plan card (in the transcript) and the pane, so
// "Edit plan" on the card and "Approve disabled while dirty" read the same draft.

import { useCallback, useState } from 'react';
import type { ConversationBlock } from '../../contract/conversation-view';
import ConversationView, { type ConversationViewProps } from '../features/conversation/ConversationView';
import { ConductorHeader } from '../features/orchestrator/ConductorHeader';
import { FleetPlaceholder } from '../features/orchestrator/FleetPlaceholder';
import { anchorCandidates } from '../features/orchestrator/plan-draft';
import { ProposedPlanPane } from '../features/orchestrator/ProposedPlanPane';
import { SpawnPlanCard } from '../features/orchestrator/SpawnPlanCard';
import { usePlanAnchor } from '../features/orchestrator/usePlanAnchor';
import { usePlanReview } from '../features/orchestrator/usePlanReview';
import { useSessionMeta } from '../lib/hooks/useSessionMeta';
import './orchestrator-session.css';

export const PLAN_PLACEHOLDER = 'Change the plan…';
export const STEER_PLACEHOLDER = 'Steer the orchestrator…';

export default function OrchestratorSessionView(props: ConversationViewProps) {
  const { sessionId } = props;
  const meta = useSessionMeta(sessionId);
  const review = usePlanReview(sessionId);
  const requestId = review.pending?.requestId ?? null;

  // Only the candidate ids reach state (a primitive), so a streamed token that changes no settled
  // Bash row re-renders nothing here.
  const [candidatesKey, setCandidatesKey] = useState('');
  const onRenderedBlocks = useCallback(
    (blocks: readonly ConversationBlock[]) => setCandidatesKey(anchorCandidates(blocks, Number.POSITIVE_INFINITY).join(' ')),
    [],
  );
  const anchor = usePlanAnchor(sessionId, candidatesKey, requestId);

  const card = review.pending ? <SpawnPlanCard key={review.pending.requestId} review={review} /> : null;
  const anchoredId = anchor.kind === 'resolved' ? anchor.blockId : null;
  const override = card && anchoredId !== null ? { blockId: anchoredId, node: card } : null;
  const pinned = card && anchor.kind === 'resolved' && anchoredId === null ? <div className="orch-session__pinned">{card}</div> : null;

  return (
    <div className="orch-session">
      <div className="orch-session__conductor">
        <ConductorHeader meta={meta} />
        <ConversationView
          {...props}
          toolRowOverride={override}
          aboveComposer={pinned}
          composerPlaceholder={review.pending ? PLAN_PLACEHOLDER : STEER_PLACEHOLDER}
          onRenderedBlocks={onRenderedBlocks}
        />
      </div>
      <div className="orch-session__side">
        {review.pending ? (
          <ProposedPlanPane review={review} accountId={meta?.accountId ?? 'default'} />
        ) : (
          <FleetPlaceholder orchestratorId={sessionId} />
        )}
      </div>
    </div>
  );
}
