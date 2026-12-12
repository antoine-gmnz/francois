// FRAN-90 (FV-6) — the scroll of a large plan's timeline. It stands on the live steps and follows
// them, until the user scrolls it: from then on it stays where they left it, for as long as the
// session is open (orchestratorStore.fleetViews, so a remount of the pane keeps it).
//
// It also holds still under the pointer or the keyboard's focus, so that a row never slides away
// from a click, and catches up once they leave.

import { useCallback, useEffect, useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';
import type { SessionId } from '../../../contract/common';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { isOwnScroll } from './fleet-large';
import { ROW_HEIGHT } from './fleet-timeline-links';

export interface TimelineScroll {
  ref: RefObject<HTMLDivElement>;
  onScroll: () => void;
  onPointerLeave: () => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

/** `start` is the row to put on top, null to stay put (liveWindowStart). */
export function useTimelineScroll(orchestratorId: SessionId, start: number | null): TimelineScroll {
  const ref = useRef<HTMLDivElement>(null);
  /** Where it was last put by this hook; null before the first time. */
  const placed = useRef<number | null>(null);

  const place = useCallback(() => {
    const el = ref.current;
    if (!el || el.clientHeight === 0) return; // a held session is display: none
    const held = useOrchestratorStore.getState().fleetViews[orchestratorId]?.timelineTop ?? null;
    if (placed.current !== null && (held !== null || el.matches(':hover, :focus-within'))) return;
    const top = held ?? (start === null ? null : start * ROW_HEIGHT);
    if (top !== null) el.scrollTop = top;
    placed.current = el.scrollTop;
  }, [orchestratorId, start]);

  useLayoutEffect(place, [place]);
  // Back on screen, or its rows just outgrew the window.
  useEffect(() => {
    if (!ref.current) return undefined;
    const seen = new ResizeObserver(place);
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [place]);

  const onScroll = () => {
    const el = ref.current;
    if (!el || el.clientHeight === 0) return;
    const own = isOwnScroll({ top: el.scrollTop, placed: placed.current ?? 0, max: el.scrollHeight - el.clientHeight });
    if (!own) useOrchestratorStore.getState().setFleetView(orchestratorId, { timelineTop: el.scrollTop });
  };

  return {
    ref,
    onScroll,
    onPointerLeave: place,
    onBlur: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) place();
    },
  };
}
