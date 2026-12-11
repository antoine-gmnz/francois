// design 9a, FRAN-43/44 (Figma T1 · Transcript / Calm) — one turn of the
// SESSION transcript. A prompt is a 2px rule beside a quiet label (initials ·
// You · clock) and its text; a reply opens on its speaker (provider mark ·
// name · model, cost on the right) and holds the prose and the tool rail
// together in one column — which is what makes a reply read as a single thing.
//
// The grouping and every derived string are pure (./transcript-turns,
// ./turn-speaker, ./thinking-blocks); this file is DOM assembly only.

import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { AssistantBody, SubagentBanner, ToolRail, ToolRow, UserBody } from './Block';
import { Arrive } from './Arrive';
import { BriefBody } from './BriefBody';
import { PlanCard } from './PlanCard';
import { ThinkingBody } from './ThinkingBlock';
import {
  formatClock,
  isFreshPrompt,
  turnIsStreaming,
  turnMeta,
  turnStartedAt,
  type TranscriptTurn,
  type TurnBlock,
} from './transcript-turns';
import type { ToolConversationBlock } from '../../../contract/conversation-view';
import type { ToolRowOverride } from './ConversationView';
import { arriveClass, arriveStyle, useArrive } from './useArrive';
import { thinkingDurationMs } from './thinking-blocks';
import type { AssistantSpeaker } from './turn-speaker';
import { ProviderMark } from '../../ui/ProviderMark';
import { DEFAULT_DENSITY, foldTurn, type FoldSegment, type TranscriptDensity } from './transcript-fold';
import { FoldPinContext } from './fold-pin';
import { FailedStep, WorkLine } from './WorkLine';
import { useFoldingOut } from './useFoldingOut';
import type { ProviderKind } from '../../ui/provider-mark';
import './conversation.css';

/** A reply's label until the session meta names its vendor. */
const WHO = 'Francois';

// transcript-perf FR-2/FR-4: wrapped in React.memo. `now` is only ever
// dereferenced by a STREAMING turn's `turnMeta` (turnSpanMs falls back to the
// turn's own fixed end time otherwise) — the caller (ConversationView) passes
// a frozen value to every settled turn, so the 1s clock's changing prop
// reaches exactly the one turn that is actually running and every other
// Turn's shallow prop comparison bails.
function TurnImpl({
  turn,
  model,
  now,
  sessionId,
  onOpenShell,
  planBlockId,
  rowOverride,
  userInitials,
  speaker,
  density = DEFAULT_DENSITY,
  promptAt,
  reveal,
  userLabel,
  userMark,
  briefBlockId,
  briefKey,
}: {
  turn: TranscriptTurn;
  /** The session's model, shown on a reply. Absent on an agent trail or before meta lands. */
  model?: string;
  /** Ticking clock while streaming; a frozen, unused value otherwise. */
  now: number;
  /** command-inspect: threaded down to each tool row's rail for its `stepDetail` fetch. */
  sessionId: string;
  /** command-inspect FR-16: threaded to each tool row's StepDetailPanel — see ConversationView. */
  onOpenShell?: () => void;
  /** plan-view: the transcript's latest plan block, passed ONLY to the turn
   *  holding it (so a new plan re-renders two turns, not every one). */
  planBlockId?: string;
  /** orchestrator §10.4: a node drawn in place of one of this turn's tool rows. */
  rowOverride?: ToolRowOverride | null;
  /** FRAN-43: the session account's initials for a prompt's avatar; '' or absent draws none. */
  userInitials?: string;
  /** FRAN-44: the vendor behind the replies (mark + name); absent ⇒ the generic label. */
  speaker?: AssistantSpeaker | null;
  /** FRAN-60: Focus folds finished steps into one work line; Detailed is the full thread. FRAN-62 owns the switch. */
  density?: TranscriptDensity;
  /** FRAN-60: the stamp of the prompt this reply answers — where "Worked" starts when the reply's own blocks carry none. */
  promptAt?: number;
  /**
   * FRAN-62: a reveal (search hit, jump to step) aimed at one of this turn's
   * blocks — passed ONLY to the turn holding it, like planBlockId, so every
   * other Turn's memo still bails. A new `seq` opens the work line if the
   * block folded into it.
   */
  reveal?: { blockId: string; seq: number };
  /** FRAN-55: a prompt someone else sent — the drill-in's `Task from <parent>` in place of `You`. */
  userLabel?: string;
  /** FRAN-55: the sender's provider mark, drawn in place of the initials avatar. */
  userMark?: ProviderKind;
  /** jira-tickets FR-25c: the brief's block id — passed only to the turn holding it. */
  briefBlockId?: string;
  /** jira-tickets FR-25c: the session's ticket key, for the `Brief · <KEY>` head. */
  briefKey?: string;
}) {
  const startedAt = turnStartedAt(turn);
  // A reply states what it cost; a prompt states its clock, in its label.
  const meta = turnMeta(turn, now);
  // Decided once, at mount: the class must not drop off mid-animation when the
  // stamp ages past the window on a later render.
  // A delegated task (userMark) was never typed here, so it never plays the send.
  const [sent] = useState(() => userMark === undefined && isFreshPrompt(turn, Date.now()));
  // FRAN-42: a brand-new turn's gutter and header land with its first block
  // (same id, same stagger index) rather than popping in above a fading body.
  // A sent prompt already plays its own land animation — never both.
  const headArrive = useArrive(turn.blocks[0]?.blockId ?? '', sent);

  const live = turnIsStreaming(turn);
  // FRAN-60: live blocks carry no stamp, so the turn times what it watched —
  // from the first render that saw it streaming to the one that saw it stop.
  const watched = useWatchedSpan(live);
  // Sticky choices: what the user opened stays open as events arrive — the
  // work line's own flag, and the visible steps they opened (pinned).
  const [workOpen, setWorkOpen] = useState(false);
  const toggleWork = useCallback(() => setWorkOpen((o) => !o), []);
  const [pinned, setPinned] = useState<ReadonlySet<string>>(EMPTY_SET);
  const pin = useCallback((id: string) => setPinned((p) => (p.has(id) ? p : new Set(p).add(id))), []);
  const overrideId = rowOverride?.blockId;
  const keep = useMemo(() => {
    const ids = new Set<string>();
    if (planBlockId !== undefined) ids.add(planBlockId);
    if (overrideId !== undefined) ids.add(overrideId);
    return ids;
  }, [planBlockId, overrideId]);
  const fold = useMemo(
    () =>
      turn.role === 'user'
        ? null
        : foldTurn(turn.blocks, { density, live, now, pinned, keep, startedAt: promptAt ?? watched.start, endedAt: watched.end }),
    [turn.role, turn.blocks, density, live, now, pinned, keep, promptAt, watched.start, watched.end],
  );
  const work = fold?.segments.find((s) => s.kind === 'work');
  const liveSteps = useMemo(
    () => (fold === null ? [] : fold.segments.flatMap((s) => (s.kind === 'block' && s.block.kind === 'tool' && s.block.isStreaming ? [s.block] : []))),
    [fold],
  );
  // FRAN-62: open the work line under a reveal aimed into it — decided during
  // render, so the row is in the DOM by the commit the host scrolls after.
  const [revealSeen, setRevealSeen] = useState<number | undefined>(undefined);
  if (reveal !== undefined && reveal.seq !== revealSeen) {
    setRevealSeen(reveal.seq);
    if (!workOpen && work?.kind === 'work' && work.steps.some((s) => s.block.blockId === reveal.blockId)) setWorkOpen(true);
  }
  const leaving = useFoldingOut(liveSteps, work?.kind === 'work' ? work.steps : NO_STEPS);

  const ctx: BodyCtx = { sessionId, onOpenShell, planBlockId, live, rowOverride: rowOverride ?? null, sent, blocks: turn.blocks, briefId: briefKey ? (briefBlockId ?? null) : null };
  const body =
    fold === null
      ? renderBody(turn.blocks.map((b, index) => ({ kind: 'block', block: b, index, failed: false })), ctx)
      : renderBody(fold.segments, ctx, {
          focus: density === 'focus',
          workOpen,
          toggleWork,
          // Open, the line already lists the settling step — no ghost beside it.
          leaving: workOpen ? NO_LEAVING : leaving,
        });

  if (turn.role === 'user') {
    // FRAN-43: no card. A 2px rule down the left edge and a quiet label
    // (initials · You · clock) are what set a prompt apart from the reply.
    return (
      <div className={`turn turn--user${sent ? ' turn--sent' : ''}`}>
        <span className={'turn__rule-v' + arriveClass(headArrive)} style={arriveStyle(headArrive)} aria-hidden="true" />
        <div className="turn__col">
          <div className={'turn__head' + arriveClass(headArrive)} style={arriveStyle(headArrive)}>
            {userMark !== undefined ? (
              <ProviderMark provider={userMark} size={16} title="" />
            ) : (
              userInitials !== undefined &&
              userInitials !== '' && (
                <span className="turn__avatar" aria-hidden="true">
                  {userInitials}
                </span>
              )
            )}
            <span className="turn__who">{briefBlockId && briefKey ? `Brief · ${briefKey}` : (userLabel ?? 'You')}</span>
            {startedAt !== null && <span className="turn__clock">{formatClock(startedAt)}</span>}
          </div>
          <div className="turn__body">{body}</div>
        </div>
      </div>
    );
  }

  // FRAN-44 (Figma T1 · "Speaker" 363:36621): who wrote the reply — the
  // vendor's mark, its name, the model — then the turn's cost, faint, on the right.
  return (
    <div className="turn turn--assistant">
      <div className="turn__col">
        <div className={'turn__head' + arriveClass(headArrive)} style={arriveStyle(headArrive)}>
          {speaker !== undefined && speaker !== null ? (
            <>
              {/* FRAN-49: alive only while THIS turn streams — the one live mark
                  per active turn; every settled turn's mark stays still. */}
              <ProviderMark provider={speaker.provider} size={16} title="" live={turnIsStreaming(turn)} />
              <span className="turn__speaker">{speaker.name}</span>
            </>
          ) : (
            <span className="turn__who">{WHO}</span>
          )}
          {model !== undefined && model !== '' && <span className="turn__model">{model}</span>}
          <span className="turn__rule" />
          {meta !== '' && <span className="turn__meta">{meta}</span>}
        </div>
        <FoldPinContext.Provider value={density === 'focus' ? pin : null}>
          <div className="turn__body">{body}</div>
        </FoldPinContext.Provider>
      </div>
    </div>
  );
}

export default memo(TurnImpl);

const EMPTY_SET: ReadonlySet<string> = new Set();
const NO_STEPS: never[] = [];
const NO_LEAVING: ToolConversationBlock[] = [];

/** FRAN-60: when this turn was seen streaming, and when it was seen to stop. */
function useWatchedSpan(live: boolean): { start: number | undefined; end: number | undefined } {
  const span = useRef<{ start: number | undefined; end: number | undefined }>({ start: undefined, end: undefined });
  if (live && span.current.start === undefined) span.current = { start: Date.now(), end: undefined };
  else if (!live && span.current.start !== undefined && span.current.end === undefined) span.current = { ...span.current, end: Date.now() };
  return span.current;
}

interface BodyCtx {
  sessionId: string;
  onOpenShell: (() => void) | undefined;
  planBlockId: string | undefined;
  live: boolean;
  rowOverride: ToolRowOverride | null;
  sent: boolean;
  blocks: TurnBlock[];
  /** jira-tickets FR-25c: the brief's block id, drawn as a BriefBody; null when this turn holds none. */
  briefId: string | null;
}

interface FocusCtx {
  focus: boolean;
  workOpen: boolean;
  toggleWork: () => void;
  /** Steps sliding into the work line right now (WorkLine.useFoldingOut). */
  leaving: ToolConversationBlock[];
}

/**
 * Lay the turn's segments out, collapsing each run of consecutive visible tool
 * calls onto one rail. Prose and dispatches break a run — they are what the run
 * is being indented UNDER, so folding them in would lose the ordering that
 * makes a turn readable as "said this, did that, then said this". In Focus
 * (FRAN-60) the finished steps arrive already folded into one `work` segment.
 */
function renderBody(segments: FoldSegment[], ctx: BodyCtx, focus?: FocusCtx) {
  const { sessionId, onOpenShell, planBlockId, live, rowOverride, sent, blocks, briefId } = ctx;
  // FRAN-42: every piece but the rail sits in an <Arrive> (always rendered, so
  // the tree never changes shape); a rail's rows arrive one by one inside it
  // (ToolRow), which is what lets a row appended to an existing rail fade in.
  const piece = (id: string, node: React.ReactNode) => (
    <Arrive key={id} id={id} className="turn__piece" off={sent} anchor={id}>
      {node}
    </Arrive>
  );
  const out: React.ReactNode[] = [];
  let run: ToolConversationBlock[] = [];
  const flush = () => {
    if (run.length === 0) return;
    out.push(<ToolRail key={`rail:${run[0]!.blockId}`} blocks={run} sessionId={sessionId} onOpenShell={onOpenShell} />);
    run = [];
  };
  for (const seg of segments) {
    if (seg.kind === 'work') {
      flush();
      // Keyed by the turn, not by a step: the line keeps its open state (and
      // the rows open inside it) however many steps fold in after it opened.
      out.push(
        <WorkLine
          key="work"
          steps={seg.steps}
          summary={seg.summary}
          blocks={blocks}
          open={focus?.workOpen ?? false}
          onToggle={focus?.toggleWork ?? noop}
          sessionId={sessionId}
          onOpenShell={onOpenShell}
        />,
      );
      for (const b of focus?.leaving ?? []) {
        out.push(
          <div key={`fold:${b.blockId}`} className="work-fold-out" aria-hidden="true">
            <div className="work-fold-out__inner toolrail">
              <ToolRow b={b} />
            </div>
          </div>,
        );
      }
      continue;
    }
    const b = seg.block;
    // plan-view: the latest plan breaks the run and stands as its own card;
    // an earlier one stays a compact row on the rail.
    if (b.kind === 'tool' && b.blockId === planBlockId && b.plan !== undefined) {
      flush();
      out.push(piece(b.blockId, <PlanCard plan={b.plan} live={live} />));
      continue;
    }
    if (b.kind === 'tool' && rowOverride !== null && b.blockId === rowOverride.blockId) {
      flush();
      out.push(piece(b.blockId, <div className="turn__override">{rowOverride.node}</div>));
      continue;
    }
    // FRAN-60 · Errors: in Focus a failed step stands alone, with its first error line.
    if (b.kind === 'tool' && seg.failed && focus?.focus === true) {
      flush();
      out.push(piece(b.blockId, <FailedStep b={b} sessionId={sessionId} onOpenShell={onOpenShell} />));
      continue;
    }
    if (b.kind === 'tool') {
      run.push(b);
      continue;
    }
    flush();
    if (b.kind === 'user' && b.blockId === briefId) out.push(piece(b.blockId, <BriefBody b={b} />));
    else if (b.kind === 'user') out.push(piece(b.blockId, <UserBody b={b} />));
    else if (b.kind === 'assistant') out.push(piece(b.blockId, <AssistantBody b={b} />));
    else if (b.kind === 'thinking') out.push(piece(b.blockId, <ThinkingBody b={b} durationMs={thinkingDurationMs(blocks, seg.index)} />));
    else out.push(piece(b.blockId, <SubagentBanner b={b} />));
  }
  flush();
  return out;
}

function noop() {}
