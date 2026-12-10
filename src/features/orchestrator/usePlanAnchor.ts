// orchestrator §10.4 — which transcript row the plan card replaces. A Claude Code Bash row carries
// only its command (cut at 60 chars) and `N lines`, so the output that names the `requestId` is
// read from its StepDetail record (`conversation_step_detail`), fetched lazily for the newest few
// settled Bash rows and memoized for the hook's life (a settled step's record never changes).
// The decision itself is pure: `placePlanCard` in ./plan-draft.
//
// The card is placed ONCE per request and never moves: the core emits `fleet.update` with
// `pending` before the CLI's spawn row settles, so answering "pinned" at once and later moving the
// card into the row would remount it (focus and the ⌘⏎ scope lost). Instead it stays `resolving`
// (rendered nowhere — the PROPOSED PLAN pane still shows the plan) while the spawn row runs or its
// output is being read, bounded by PLACEMENT_WAIT_MS, after which it pins.

import { useEffect, useRef, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import { stepDetail } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { parseAnchorScan, placePlanCard, type PlanPlacement, type PlanPlacementHeld } from './plan-draft';

/** How many of the newest settled Bash rows are probed. */
export const ANCHOR_PROBE_CAP = 12;
/** The longest the card stays unplaced before it pins. */
export const PLACEMENT_WAIT_MS = 2500;

/**
 * `scanKey` is `anchorScanKey` of the rendered rows — a primitive, so the effect re-runs only when
 * the candidates or the in-flight flag actually change — and null until the transcript has
 * reported once.
 */
export function usePlanAnchor(sessionId: SessionId, scanKey: string | null, requestId: string | null): PlanPlacement {
  const outputs = useRef(new Map<string, string | null>());
  const held = useRef<PlanPlacementHeld | null>(null);
  const mounted = useMounted();
  const [, bump] = useState(0);
  const [expiredFor, setExpiredFor] = useState<string | null>(null);

  useEffect(() => {
    if (requestId === null) return;
    const ids = parseAnchorScan(scanKey).candidates.slice(0, ANCHOR_PROBE_CAP);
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
  }, [sessionId, scanKey, requestId, mounted]);

  // The bounded wait: a request still unplaced after PLACEMENT_WAIT_MS pins.
  useEffect(() => {
    if (requestId === null) return;
    const timer = setTimeout(() => {
      if (mounted.current) setExpiredFor(requestId);
    }, PLACEMENT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [requestId, mounted]);

  if (requestId === null) return { kind: 'pinned' };
  const scan = parseAnchorScan(scanKey);
  const candidates = scan.candidates;
  // Transcript order (candidates arrive newest first). Rows past the probe cap are never read:
  // `null` (unreadable), so they cannot hold the card in `resolving`.
  const rows = [...candidates].reverse().map((id) => {
    const probed = candidates.indexOf(id) < ANCHOR_PROBE_CAP;
    return { blockId: id, output: probed ? outputs.current.get(id) : null };
  });
  const placement = placePlanCard({
    requestId,
    rows,
    reported: scanKey !== null,
    bashInFlight: scan.bashInFlight,
    expired: expiredFor === requestId,
    placed: held.current,
  });
  if (placement.kind !== 'resolving') held.current = { requestId, at: placement };
  return placement;
}
