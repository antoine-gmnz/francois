// FRAN-91 (FV-7) — the keyboard in the Fleet pane. Two lists, each walked with the arrows, Home and
// End: the timeline's rows, and the cards with the *N done* line. Enter opens the session of the one
// that has the focus; a step without a session does what a click does. The controls inside a card
// are reached with Tab and keep their own keys.

/** The index the key leads to, or null when the key is not one of the list's. */
export function nextStop(key: string, index: number, count: number): number | null {
  if (index < 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return Math.min(index + 1, count - 1);
    case 'ArrowUp':
    case 'ArrowLeft':
      return Math.max(index - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

const ROW = '.fleet-tl__row';
/** Everything the arrows stop on below the timeline, in the order it is painted. */
export const CARD_STOPS = '.fleet-card, .fleet-done';

/** The roster listens to these on the window, whatever has the focus (useSidebarKeyboard). */
const ROSTER_KEYS = ['ArrowDown', 'ArrowUp', 'Enter'];

/** Handles a key pressed on a row or a card itself; a control inside a card keeps its own keys. */
export function onFleetKey(e: KeyboardEvent, pane: HTMLElement, openStep: (stepKey: string) => boolean): void {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  // Pressed in the fleet, so not for the roster: its cursor must not move, nor open a session.
  if (ROSTER_KEYS.includes(e.key)) e.stopPropagation();
  const at = e.target as HTMLElement;
  const stops = at.matches(ROW) ? ROW : at.matches(CARD_STOPS) ? CARD_STOPS : null;
  if (!stops) return;
  if (e.key === 'Enter') {
    if (at.dataset.step && openStep(at.dataset.step)) e.preventDefault();
    return;
  }
  const list = [...pane.querySelectorAll<HTMLElement>(stops)];
  const next = nextStop(e.key, list.indexOf(at), list.length);
  if (next === null) return;
  e.preventDefault();
  list[next].focus();
}
