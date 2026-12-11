// FRAN-60 (TC-12, Figma T2 · "Work summary (folded)" 391:41186): Focus's one
// line of finished work — ▸ · step dots · "Worked 1m 12s" · what it did ·
// +45 −25 — that unfolds in place into the steps it holds. The fold itself is
// pure (./transcript-fold); this file is DOM only, plus two small pieces of
// state that cannot be pure: which visible step the user opened (pinned, so it
// does not fold away under them) and which step is mid-way into the line.

import { memo, useEffect, useState } from 'react';
import type { ToolConversationBlock } from '../../../contract/conversation-view';
import type { SessionId } from '../../../contract/common';
import { stepDetail as fetchStepDetail } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { ToolRail, ToolRow } from './Block';
import { ThinkingBody } from './ThinkingBlock';
import { FoldPinContext } from './fold-pin';
import { thinkingDurationMs } from './thinking-blocks';
import { firstErrorLine, workedLabel, workSummaryParts, type FoldedStep, type WorkSummary } from './transcript-fold';
import type { TurnBlock } from './transcript-turns';
import './work-line.css';

function WorkLineImpl({
  steps,
  summary,
  blocks,
  open,
  onToggle,
  sessionId,
  onOpenShell,
}: {
  steps: FoldedStep[];
  summary: WorkSummary;
  /** The whole turn — a thought's duration is read off the block after it. */
  blocks: readonly TurnBlock[];
  open: boolean;
  onToggle: () => void;
  sessionId: SessionId;
  onOpenShell?: () => void;
}) {
  const parts = workSummaryParts(summary);
  const dots = Array.from({ length: summary.dots }, (_, i) => <span key={i} className="workline__dot" />);
  return (
    <div className={'workline' + (open ? ' workline--open' : '')}>
      <button type="button" className="workline__row" aria-expanded={open} onClick={onToggle}>
        <span className="workline__caret" aria-hidden="true">
          ▸
        </span>
        <span className="workline__dots" aria-hidden="true">
          {dots}
        </span>
        <span className="workline__worked">{workedLabel(summary)}</span>
        {parts.length > 0 && <span className="workline__parts">· {parts.join(' · ')}</span>}
        {(summary.added > 0 || summary.removed > 0) && (
          <span className="workline__delta">
            <span className="workline__add">+{summary.added}</span>
            <span className="workline__del">−{summary.removed}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="workline__steps">
          {/* A step opened in here is already in the line: no pin, or opening
              it would throw it out of the line and remount it closed. */}
          <FoldPinContext.Provider value={null}>
            <div className="workline__steps-inner">{renderSteps(steps, blocks, sessionId, onOpenShell)}</div>
          </FoldPinContext.Provider>
        </div>
      )}
    </div>
  );
}
export const WorkLine = memo(WorkLineImpl);

/** The folded steps, unfolded: consecutive calls share a rail, a thought opens in place. */
function renderSteps(steps: FoldedStep[], blocks: readonly TurnBlock[], sessionId: SessionId, onOpenShell?: () => void) {
  const out: React.ReactNode[] = [];
  let run: ToolConversationBlock[] = [];
  const flush = () => {
    if (run.length === 0) return;
    out.push(<ToolRail key={`rail:${run[0]!.blockId}`} blocks={run} sessionId={sessionId} onOpenShell={onOpenShell} />);
    run = [];
  };
  for (const { block: b, index } of steps) {
    if (b.kind === 'tool') {
      run.push(b);
      continue;
    }
    flush();
    out.push(<ThinkingBody key={b.blockId} b={b} durationMs={thinkingDurationMs(blocks, index)} />);
  }
  flush();
  return out;
}

/**
 * Folding rules · "Errors": a failed step stays out of the line, red, with its
 * first error line under it. The line is whatever the block already carries —
 * a hook refusal's reason (the row's own chip says it), a runtime call's
 * output — else, for a Claude step with a record, the record's output, fetched
 * once on mount. That output is a tail-biased slice, so on a very long result
 * its "first line" is the first line that was kept.
 */
function FailedStepImpl({ b, sessionId, onOpenShell }: { b: ToolConversationBlock; sessionId: SessionId; onOpenShell?: () => void }) {
  const inline = b.tone === 'hookRefusal' ? null : firstErrorLine(b.execution?.outputText);
  const [fetched, setFetched] = useState<string | null>(null);
  const mounted = useMounted();
  const needsFetch = inline === null && b.tone !== 'hookRefusal' && b.hasDetail === true;
  useEffect(() => {
    if (!needsFetch) return;
    void fetchStepDetail(sessionId, b.blockId).then((res) => {
      if (mounted.current && res.ok) setFetched(firstErrorLine(res.data.body.output.text));
    });
  }, [needsFetch, sessionId, b.blockId, mounted]);
  const line = inline ?? fetched;
  return (
    <div className="failed-step">
      <div className="toolrail">
        <ToolRow b={b} sessionId={sessionId} onOpenShell={onOpenShell} />
      </div>
      {line !== null && <div className="failed-step__line">{line}</div>}
    </div>
  );
}
export const FailedStep = memo(FailedStepImpl);
