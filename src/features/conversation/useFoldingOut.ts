// FRAN-60: a step that was drawn live and has just folded slides into the
// work line instead of vanishing. Split from WorkLine.tsx so that file only
// exports components (fast refresh).

import { useEffect, useState } from 'react';
import type { ToolConversationBlock } from '../../../contract/conversation-view';
import type { FoldedStep } from './transcript-fold';

/** How long a just-settled step takes to slide into the line — `.work-fold-out` (240ms height + fade). */
export const WORK_FOLD_MS = 240;

/**
 * "When a step ends it slides into the work line": a step that was drawn live
 * and has just folded is kept on screen for WORK_FOLD_MS more, under a class
 * whose CSS collapses its height and fades it. One timeout per fold event —
 * never a per-frame JS animation — and decided during render, so there is no
 * frame where the row has vanished and its exit has not started yet.
 */
export function useFoldingOut(liveSteps: readonly ToolConversationBlock[], folded: readonly FoldedStep[]): ToolConversationBlock[] {
  const liveKey = liveSteps.map((b) => b.blockId).join('|');
  const [seen, setSeen] = useState<{ key: string; ids: string[] }>({ key: liveKey, ids: liveSteps.map((b) => b.blockId) });
  const [leaving, setLeaving] = useState<ToolConversationBlock[]>([]);
  if (seen.key !== liveKey) {
    const gone: ToolConversationBlock[] = [];
    for (const id of seen.ids) {
      const f = folded.find((s) => s.block.blockId === id);
      if (f !== undefined && f.block.kind === 'tool') gone.push(f.block);
    }
    setSeen({ key: liveKey, ids: liveSteps.map((b) => b.blockId) });
    if (gone.length > 0) setLeaving((l) => [...l, ...gone]);
  }
  useEffect(() => {
    if (leaving.length === 0) return;
    const t = setTimeout(() => setLeaving([]), WORK_FOLD_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  return leaving;
}
