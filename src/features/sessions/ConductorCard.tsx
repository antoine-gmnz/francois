// An orchestrator in the roster — Figma "Roster Live / Row" Orchestrator · Proposal · Budget ·
// Child * (415:42574) and the S3 tree (417:44026). A card that says, in this order, whatever holds:
//
//   its own ask   an approval, a question or a failure of the conductor itself — as any row says it
//   proposal      *Wants to spawn N sessions*, the draft strip, the step names, Review plan. The
//                 plan is never approved from here: the Conductor shows what each step will do.
//   budget        the token meter full and violet, new spawns paused
//   conducting    the step strip, `done / total`, the token meter
//
// A settled one is a single quiet line. Whatever it reads, its fleet hangs under it: one 24px line
// per step, in plan order (orchestrator-placement.ts).

import { pickModeOf } from './bulk-removal';
import type { ReactNode } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { FleetMeters } from '../../../contract/orchestrator';
import { tokenMeter } from '../../lib/fleet-cards';
import { budgetHolds, orchestratorPhase, orchestratorRosterLine } from '../../lib/orchestrator-attention';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Meter } from '../../ui/Meter';
import { FlowTile } from '../../ui/ProjectTile';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { AttentionNote } from './AttentionNote';
import { stepProgress, type TreeLine, type TreeLineKind } from './orchestrator-placement';
import { rowClassNames, type RosterRowContext } from './roster-context';
import { attentionNote, rowTitle } from './roster-row';
import { RowHead } from './RowHead';
import { foldedSummary } from './tree-fold';
import type { SessionState } from './state-groups';
import './conductor-card.css';

export interface ConductorCardProps {
  session: SessionMeta;
  state: SessionState;
  ctx: RosterRowContext;
  /** Its own parked approval, already laid out. */
  ask: ReactNode;
  /** A Cohorte ask on it. */
  note: string | null;
}

const NO_LINES: readonly TreeLine[] = [];
const BUDGET_LINE = 'Budget reached — new spawns paused';

export function ConductorCard({ session, state, ctx, ask, note }: ConductorCardProps): JSX.Element {
  const fleet = useOrchestratorStore((s) => s.fleets[session.id]);
  const sessions = useStore((s) => s.sessions);
  const since = useStore((s) => s.runningSince.get(session.id));
  const activity = useStore((s) => s.sessionActivity.get(session.id));
  const unseen = useStore((s) => s.unseenTurns[session.id] === true);

  const lines = ctx.placement.trees.get(session.id) ?? NO_LINES;
  const painted = ctx.paintedTrees.get(session.id) ?? NO_LINES;
  const folded = ctx.collapsedTrees.has(session.id);
  const line = orchestratorRosterLine(orchestratorPhase(fleet, sessions));
  const plan = fleet?.pending;
  const budget = !plan && budgetHolds(fleet);
  const attention = state === 'attention';
  const live = state === 'running';
  const failed = attention && session.status === 'error' && note === null && !plan && !budget;
  const { steps, done } = stepProgress(lines);
  const working = !plan && !budget && steps.some((s) => s.kind !== 'done' && s.kind !== 'failed');

  return (
    <div className="roster-row-wrap">
      <div className={live ? 'conductor conductor--live' : 'conductor'}>
        <div
          className={rowClassNames(session, ctx, failed ? 'danger' : attention ? 'attention' : null, ctx.motionOf(session.id))}
          title={rowTitle(session, ctx.home)}
          onClick={(e) => ctx.onSelect(session.id, pickModeOf(e))}
          onContextMenu={(e) => {
            e.preventDefault();
            ctx.onContext(session.id, e.clientX, e.clientY);
          }}
        >
          <FlowTile tone={attention ? 'attention' : live ? 'running' : 'idle'} />
          <div className="roster-row__body">
            <RowHead
              session={session}
              ctx={ctx}
              weight={attention || live || unseen ? 'strong' : 'quiet'}
              live={live}
              clock={live && since !== undefined ? formatElapsed(ctx.now - since) : formatRelativeTime(session.lastActivityAt, ctx.now)}
            />
            {ask ?? <OwnNote session={session} note={note} />}
            {plan ? (
              <>
                <div className="conductor__line truncate">{line?.text}</div>
                <StepStrip
                  steps={plan.steps.map((_, i) => ({ key: String(i), kind: 'draft' }))}
                  label={`${plan.steps.length} ${plan.steps.length === 1 ? 'step' : 'steps'}`}
                />
                <div className="conductor__names truncate">{plan.steps.map((s) => s.name).join(' · ')}</div>
                <div className="roster-row__actions" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="attention" className="roster-row__decide" title="Open the Conductor on this plan" onClick={() => ctx.onReviewPlan(session.id)}>
                    Review plan
                  </Button>
                </div>
              </>
            ) : budget && fleet ? (
              <>
                <div className="conductor__line truncate" title={BUDGET_LINE}>
                  {BUDGET_LINE}
                </div>
                <TokenLine meters={fleet.meters} full />
              </>
            ) : line ? (
              <div className="conductor__line conductor__line--conducting">
                <span className="truncate">{line.text}</span>
                {line.needsYou && <span className="conductor__needs">{line.needsYou}</span>}
              </div>
            ) : (
              live && activity && <div className="roster-row__sub truncate">{activity}</div>
            )}
            {working && (
              <>
                <StepStrip steps={steps.map((s) => ({ key: s.id, kind: s.kind }))} label={`${done} / ${steps.length}`} title={`${done} of ${steps.length} steps done`} />
                {fleet && <TokenLine meters={fleet.meters} />}
              </>
            )}
          </div>
        </div>
        {lines.length > 0 && (
          <div className="conductor__tree">
            <TreeToggle lines={lines} folded={folded} onToggle={() => ctx.onToggleTree(session.id)} />
            {painted.map((l) => (
              <TreeRow key={l.id} line={l} ctx={ctx} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The conductor's own question, failure or Cohorte ask — the words any NEEDS YOU row uses. */
function OwnNote({ session, note }: { session: SessionMeta; note: string | null }) {
  const question = useStore((s) => s.pendingQuestion.get(session.id)?.text ?? null);
  if (note !== null) return <AttentionNote text={note} kind="note" />;
  if (session.status === 'error') return <AttentionNote text={attentionNote(session)} kind="danger" />;
  if (session.status === 'awaiting_input') return <AttentionNote text={attentionNote(session, question)} kind="question" />;
  if (session.status === 'awaiting_approval') return <AttentionNote text={attentionNote(session)} kind="note" />;
  return null;
}

/** One segment per step, in plan order; keyed by step, so a segment crossfades as its step moves on. */
function StepStrip({ steps, label, title }: { steps: { key: string; kind: TreeLineKind | 'draft' }[]; label: string; title?: string }) {
  return (
    <div className="conductor__meterline" title={title}>
      <span className="conductor__strip" aria-hidden>
        {steps.map((s) => (
          <i key={s.key} className={`conductor__step conductor__step--${s.kind}`} />
        ))}
      </span>
      <span className="conductor__figure">{label}</span>
    </div>
  );
}

function TokenLine({ meters, full = false }: { meters: FleetMeters; full?: boolean }) {
  const tokens = tokenMeter(meters);
  return (
    <div className="conductor__meterline" title={tokens.title ?? undefined}>
      <Meter className="conductor__tokens" fraction={tokens.fraction} tone={full ? 'attention' : 'default'} />
      <span className="conductor__figure truncate">{tokens.text} tokens</span>
    </div>
  );
}

/** The tree's head: folds the fleet away behind a count, or opens it again. */
function TreeToggle({ lines, folded, onToggle }: { lines: readonly TreeLine[]; folded: boolean; onToggle: () => void }) {
  return (
    <div
      className="conductor__toggle"
      role="button"
      aria-expanded={!folded}
      title={folded ? 'Show the sessions of this orchestrator' : 'Hide the sessions of this orchestrator'}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <span className="roster-state__caret">{folded ? '▸' : '▾'}</span>
      <span className="truncate">{folded ? foldedSummary(lines) : `${lines.length} ${lines.length === 1 ? 'session' : 'sessions'}`}</span>
    </div>
  );
}

const LINE_STATE: Record<TreeLineKind, StateKind> = {
  done: 'done',
  needsYou: 'approval',
  active: 'running',
  queued: 'pending',
  blocked: 'failed',
  failed: 'failed',
};

/** A step of the fleet. A started one opens its session; a queued one says what it waits on. */
function TreeRow({ line, ctx }: { line: TreeLine; ctx: RosterRowContext }) {
  const child = line.child;
  const since = useStore((s) => (child ? s.runningSince.get(child.id) : undefined));
  const classes = ['conductor__child', `conductor__child--${line.kind}`];
  if (child) classes.push('conductor__child--open');
  if (child && child.id === ctx.activeSessionId) classes.push('conductor__child--selected');
  if (line.id === ctx.cursorId) classes.push('conductor__child--cursor');
  if (child && ctx.pickedIds.has(child.id)) classes.push('conductor__child--picked');
  if (ctx.motionOf(line.id) === 'unfold') classes.push('conductor__child--unfold');
  return (
    <div
      className={classes.join(' ')}
      title={child ? rowTitle(child, ctx.home) : line.name}
      onClick={child ? (e) => ctx.onSelect(child.id, pickModeOf(e)) : undefined}
      onContextMenu={
        child
          ? (e) => {
              e.preventDefault();
              ctx.onContext(child.id, e.clientX, e.clientY);
            }
          : undefined
      }
    >
      <StateIcon kind={line.ask === 'question' ? 'question' : LINE_STATE[line.kind]} size={16} />
      <span className="conductor__child-name truncate">{line.name}</span>
      <span className="conductor__child-status">{childStatus(line, since, ctx.now)}</span>
    </div>
  );
}

function childStatus(line: TreeLine, since: number | undefined, now: number): string {
  const age = line.child ? formatRelativeTime(line.child.lastActivityAt, now) : null;
  switch (line.kind) {
    case 'done':
      return age ? `done ${age}` : 'done';
    case 'needsYou':
      return 'needs you';
    case 'active':
      return since !== undefined ? formatElapsed(now - since) : (age ?? 'starting');
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
    default:
      return line.after.length > 0 ? `after ${line.after.join(', ')}` : 'queued';
  }
}
