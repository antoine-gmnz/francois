// orchestrator §10.4 — which transcript row the plan card replaces. A Claude Code Bash row carries
// only its command (cut at 60 chars) and `N lines`, so the output that names the `requestId` is
// read from its StepDetail record (`conversation_step_detail`), fetched lazily for the newest few
// settled Bash rows and memoized for the hook's life (a settled step's record never changes).
// The decision itself is pure: `anchorCandidates` + `planAnchor` in ./plan-draft.

import { useEffect, useRef, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import { stepDetail } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { planAnchor } from './plan-draft';

/** How many of the newest settled Bash rows are probed. */
export const ANCHOR_PROBE_CAP = 12;

export type PlanAnchorState =
  /** Outputs still being read — render nothing yet, so the card does not jump. */
  | { kind: 'resolving' }
  /** `blockId` null ⇒ pin the card above the composer. */
  | { kind: 'resolved'; blockId: string | null };

/**
 * `candidatesKey` is every settled Bash row with a record, newest first (`anchorCandidates`),
 * joined with spaces so the effect re-runs only when the set actually changes. Only the newest
 * `ANCHOR_PROBE_CAP` are fetched.
 *
 * Stable by design: once a row is found it stays the anchor for that request while it is still
 * rendered (rows only append, and the earliest match wins), and once the first answer is in, a
 * newly settled row is probed in the background without un-rendering the card — a remount would
 * lose a half-typed deny reason and the focus ⌘⏎ depends on.
 */
export function usePlanAnchor(sessionId: SessionId, candidatesKey: string, requestId: string | null): PlanAnchorState {
  const outputs = useRef(new Map<string, string | null>());
  const found = useRef<{ requestId: string; blockId: string } | null>(null);
  const answered = useRef<string | null>(null);
  const mounted = useMounted();
  const [, bump] = useState(0);
  const all = candidatesKey === '' ? [] : candidatesKey.split(' ');
  const probe = all.slice(0, ANCHOR_PROBE_CAP);

  useEffect(() => {
    if (requestId === null) return;
    const ids = candidatesKey === '' ? [] : candidatesKey.split(' ').slice(0, ANCHOR_PROBE_CAP);
    const missing = ids.filter((id) => !outputs.current.has(id));
    if (missing.length === 0) return;
    void Promise.all(
      missing.map((id) =>
        stepDetail(sessionId, id)
          .then((r) => (r.ok ? r.data.body.output.text : null))
          .catch(() => null)
          .then((text) => outputs.current.set(id, text)),
      ),
    ).then(() => {
      if (mounted.current) bump((n) => n + 1);
    });
  }, [sessionId, candidatesKey, requestId, mounted]);

  if (requestId === null) return { kind: 'resolved', blockId: null };
  const held = found.current;
  if (held !== null && held.requestId === requestId && all.includes(held.blockId)) return { kind: 'resolved', blockId: held.blockId };

  // Transcript order for planAnchor: candidates arrive newest first.
  const rows = [...probe].reverse().map((id) => ({ blockId: id, output: outputs.current.get(id) ?? null }));
  const blockId = planAnchor(rows, requestId);
  if (blockId !== null) {
    found.current = { requestId, blockId };
    answered.current = requestId;
    return { kind: 'resolved', blockId };
  }
  if (probe.some((id) => !outputs.current.has(id)) && answered.current !== requestId) return { kind: 'resolving' };
  answered.current = requestId;
  return { kind: 'resolved', blockId: null };
}
