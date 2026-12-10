// design 9a — one turn of the SESSION transcript.
//
// Before this the transcript was a flat list: every block carried its own glyph
// in its own gutter, so a reply that wrote two files and ran the suite read as
// five unrelated lines. A turn is one glyph, one header stating who spoke and
// what the reply cost, and one content column holding the prose and the tool
// rail together — which is what makes a reply read as a single thing.
//
// The grouping and every derived string are pure (./transcript-turns); this
// file is DOM assembly only.

import { memo, useState } from 'react';
import { AssistantBody, SubagentBanner, ToolRail, UserBody } from './Block';
import { Arrive } from './Arrive';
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
import './conversation.css';

/** The reply's gutter glyph — the who, carried by a mark rather than by a second label. */
const GUTTER = '⏺';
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
}) {
  const startedAt = turnStartedAt(turn);
  // A reply states what it cost; a prompt states its clock, in its label.
  const meta = turnMeta(turn, now);
  // Decided once, at mount: the class must not drop off mid-animation when the
  // stamp ages past the window on a later render.
  const [sent] = useState(() => isFreshPrompt(turn, Date.now()));
  // FRAN-42: a brand-new turn's gutter and header land with its first block
  // (same id, same stagger index) rather than popping in above a fading body.
  // A sent prompt already plays its own land animation — never both.
  const headArrive = useArrive(turn.blocks[0]?.blockId ?? '', sent);

  const body = renderBody(turn.blocks, sessionId, onOpenShell, planBlockId, turnIsStreaming(turn), rowOverride ?? null, sent);

  if (turn.role === 'user') {
    // FRAN-43: no card. A 2px rule down the left edge and a quiet label
    // (initials · You · clock) are what set a prompt apart from the reply.
    return (
      <div className={`turn turn--user${sent ? ' turn--sent' : ''}`}>
        <span className={'turn__rule-v' + arriveClass(headArrive)} style={arriveStyle(headArrive)} aria-hidden="true" />
        <div className="turn__col">
          <div className={'turn__head' + arriveClass(headArrive)} style={arriveStyle(headArrive)}>
            {userInitials !== undefined && userInitials !== '' && (
              <span className="turn__avatar" aria-hidden="true">
                {userInitials}
              </span>
            )}
            <span className="turn__who">You</span>
            {startedAt !== null && <span className="turn__clock">{formatClock(startedAt)}</span>}
          </div>
          <div className="turn__body">{body}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="turn turn--assistant">
      <span className={'turn__gutter' + arriveClass(headArrive)} style={arriveStyle(headArrive)}>
        {GUTTER}
      </span>
      <div className="turn__col">
        <div className={'turn__head' + arriveClass(headArrive)} style={arriveStyle(headArrive)}>
          <span className="turn__who">{WHO}</span>
          {model !== undefined && model !== '' && <span className="turn__model">{model}</span>}
          {/* The rule spans whatever the labels leave — it is what makes the
              header a header rather than a line of text above the body. */}
          <span className="turn__rule" />
          {meta !== '' && <span className="turn__meta">{meta}</span>}
        </div>
        <div className="turn__body">{body}</div>
      </div>
    </div>
  );
}

export default memo(TurnImpl);

/**
 * Lay the turn's blocks out, collapsing each run of consecutive tool calls onto
 * one rail. Prose and dispatches break a run — they are what the run is being
 * indented UNDER, so folding them in would lose the ordering that makes a turn
 * readable as "said this, did that, then said this".
 */
function renderBody(
  blocks: TurnBlock[],
  sessionId: string,
  onOpenShell: (() => void) | undefined,
  planBlockId: string | undefined,
  live: boolean,
  rowOverride: ToolRowOverride | null,
  sent: boolean,
) {
  // FRAN-42: every piece but the rail sits in an <Arrive> (always rendered, so
  // the tree never changes shape); a rail's rows arrive one by one inside it
  // (ToolRow), which is what lets a row appended to an existing rail fade in.
  const piece = (id: string, node: React.ReactNode) => (
    <Arrive key={id} id={id} className="turn__piece" off={sent}>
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
  for (const b of blocks) {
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
    if (b.kind === 'tool') {
      run.push(b);
      continue;
    }
    flush();
    if (b.kind === 'user') out.push(piece(b.blockId, <UserBody b={b} />));
    else if (b.kind === 'assistant') out.push(piece(b.blockId, <AssistantBody b={b} />));
    else if (b.kind === 'thinking') out.push(piece(b.blockId, <ThinkingBody b={b} />));
    else out.push(piece(b.blockId, <SubagentBanner b={b} />));
  }
  flush();
  return out;
}
