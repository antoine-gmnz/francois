// FRAN-91 (FV-7) — the keyboard's focus survives a card that moves. A step that changes kind is drawn
// by another component, in another place: the browser drops the focus with the old element, and an
// Allow that was just pressed loses it even before, when it is disabled. So the pane remembers the
// step that had it, and gives it back to that step's new card; to the *N done* line when the card
// was folded into it; to the card that took its place when the step was dropped.

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { CARD_STOPS } from './fleet-keys';

interface Held {
  id: string;
  index: number;
  /** The focus was drawn: the keyboard is in use, so the pane may scroll to follow it. */
  visible: boolean;
}

const stopsOf = (pane: HTMLElement) => [...pane.querySelectorAll<HTMLElement>(CARD_STOPS)];

/** `foldedIds`: the DOM ids of the cards the *N done* line stands for. */
export function useFleetFocus(pane: RefObject<HTMLElement>, foldedIds: ReadonlySet<string>): void {
  const held = useRef<Held | null>(null);

  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      const stop = el && pane.current?.contains(el) ? el.closest<HTMLElement>(CARD_STOPS) : null;
      held.current = el && stop && pane.current ? { id: stop.id, index: stopsOf(pane.current).indexOf(stop), visible: el.matches(':focus-visible') } : null;
    };
    // A click outside of that card leaves it, even where nothing takes the focus.
    const onPointer = (e: PointerEvent) => {
      const stop = e.target instanceof Element ? e.target.closest(CARD_STOPS) : null;
      if (stop?.id !== held.current?.id) held.current = null;
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [pane]);

  // After every commit of the pane: that is when a card may have moved.
  useLayoutEffect(() => {
    const last = held.current;
    const root = pane.current;
    if (!last || !root) return;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body) return; // not lost, or taken elsewhere
    if (root.getClientRects().length === 0) {
      held.current = null; // the session was left
      return;
    }
    const stops = stopsOf(root);
    const own = stops.find((s) => s.id === last.id) ?? (foldedIds.has(last.id) ? stops.find((s) => s.matches('.fleet-done')) : undefined);
    (own ?? stops[Math.min(last.index, stops.length - 1)])?.focus({ preventScroll: !last.visible });
  });
}
