// orchestrator FR-26, §8 "61" — the SESSION tab of an orchestrator: the **Conductor** (left, fixed
// 452px: the ordinary transcript + composer, reused through ConversationView's generic slots) and
// a right column that takes the rest — the Fleet (60), or PROPOSED PLAN while a plan is pending
// (61). A plan pending over a fleet that already has steps (a second plan) stacks the two: the
// plan — the thing waiting on you — on top, the Fleet still reachable under it.
//
// The Conductor reads as a T1 transcript (FRAN-56): card-less prompts, replies headed *<mark>
// Orchestrator · model*, and — above the composer, while it conducts — one step thread: the
// expandable *Spawned N sessions* step, a violet *needs you* step per blocked child, and the live
// *Watching …* step (ConductingBlock).
//
// Narrow (< 760px of pane, the right column hidden): *Edit plan* stacks the PROPOSED PLAN editor
// under the Conductor rather than entering an edit mode nobody can see (orchestrator-session.css).
//
// Lives in src/app because it composes two features (conversation + orchestrator) — app is the
// composition layer; a feature importing another is the cross-feature ratchet.
//
// One review owner (usePlanReview) feeds both the plan card (in the transcript) and the pane, so
// "Edit plan" on the card and "Approve disabled while dirty" read the same draft.

import { useCallback, useState } from 'react';
import type { ConversationBlock } from '../../contract/conversation-view';
import ConversationView, { type ConversationViewProps } from '../features/conversation/ConversationView';
import { ConductingThread } from '../features/orchestrator/ConductingBlock';
import { ConductorHeader } from '../features/orchestrator/ConductorHeader';
import { FleetPane } from '../features/orchestrator/FleetPane';
import { anchorScanKey } from '../features/orchestrator/plan-draft';
import { ProposedPlanPane } from '../features/orchestrator/ProposedPlanPane';
import { SpawnPlanCard } from '../features/orchestrator/SpawnPlanCard';
import { usePlanAnchor } from '../features/orchestrator/usePlanAnchor';
import { usePlanReview } from '../features/orchestrator/usePlanReview';
import { useSessionMeta } from '../lib/hooks/useSessionMeta';
import { useWindowWidth } from '../lib/hooks/useWindowWidth';
import { useCp0SittingStore } from '../lib/cp0SittingStore';
import { useOrchestratorStore } from '../lib/orchestratorStore';
import { EpicCp0Sitting } from './EpicCp0Sitting';
import './orchestrator-session.css';
import { topbarTier } from './topbar';

export const PLAN_PLACEHOLDER = 'Change the plan…';
export const STEER_PLACEHOLDER = 'Steer the orchestrator…';
/** FRAN-56: the Conductor's replies read *<mark> Orchestrator · model* (FRAN-44 speaker header). */
const CONDUCTOR_SPEAKER = 'Orchestrator';

export default function OrchestratorSessionView(props: ConversationViewProps) {
  const { sessionId } = props;
  const meta = useSessionMeta(sessionId);
  const review = usePlanReview(sessionId);
  const requestId = review.pending?.requestId ?? null;

  // Only a primitive reaches state (the candidate ids + whether a Bash row still runs), so a
  // streamed token that changes neither re-renders nothing here. Null until the transcript reports.
  const [scanKey, setScanKey] = useState<string | null>(null);
  const onRenderedBlocks = useCallback((blocks: readonly ConversationBlock[]) => setScanKey(anchorScanKey(blocks)), []);
  const anchor = usePlanAnchor(sessionId, scanKey, requestId);
  const hasSteps = useOrchestratorStore((s) => (s.fleets[sessionId]?.steps.some((x) => x.state !== 'dropped') ?? false));
  // Design brief §Responsive: below 840px of window the Fleet sheds its diff/context line.
  const compact = topbarTier(useWindowWidth()) === 'compact';

  // Placed once per request (usePlanAnchor): nowhere while resolving, then in its row or pinned
  // above the composer — never moved afterwards.
  const card = review.pending ? <SpawnPlanCard key={review.pending.requestId} review={review} /> : null;
  const override = card && anchor.kind === 'row' ? { blockId: anchor.blockId, node: card } : null;
  const pinned = card && anchor.kind === 'pinned' ? <div className="orch-session__pinned">{card}</div> : null;

  // jira-epic-cohorte §73b: once an epic's order is approved, its CP0 sitting takes the plan card's place.
  const sitting = useCp0SittingStore((s) => s.sittings[sessionId] !== undefined);
  const sittingCard = sitting && !review.pending ? (
    <div className="orch-session__pinned">
      <EpicCp0Sitting orchestratorId={sessionId} />
    </div>
  ) : null;

  const fleet = <FleetPane orchestratorId={sessionId} compact={compact} />;

  return (
    <div className="orch-session">
      <div className={review.editing ? 'orch-session__body orch-session__body--editing' : 'orch-session__body'}>
        <div className="orch-session__conductor">
          <ConductorHeader meta={meta} />
          <ConversationView
            {...props}
            toolRowOverride={override}
            aboveComposer={
              <>
                {pinned}
                {sittingCard}
                <ConductingThread orchestratorId={sessionId} showSpawn={!review.pending} />
              </>
            }
            composerPlaceholder={review.pending ? PLAN_PLACEHOLDER : STEER_PLACEHOLDER}
            onRenderedBlocks={onRenderedBlocks}
            speakerName={CONDUCTOR_SPEAKER}
          />
        </div>
        <div className="orch-session__side">
          {review.pending ? (
            <>
              <div className="orch-session__primary">
                <ProposedPlanPane review={review} accountId={meta?.accountId ?? 'default'} />
              </div>
              {hasSteps && <div className="orch-session__secondary">{fleet}</div>}
            </>
          ) : (
            fleet
          )}
        </div>
      </div>
    </div>
  );
}
