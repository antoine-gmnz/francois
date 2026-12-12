// cohorte-lisible-front (FRAN-81, CL-6) — what the session panel's Cohorte tab shows, as pure
// data. Figma C1 421:44610 (linked) and C3 421:45514 (unlinked).

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { Cp4Proposal } from '../../../contract/jira-cohorte-bridge';
import { cp4RosterLine, jiraCp4Takes } from './cp4-jira-card';
import { parseDriveTail } from './drive-lines';
import { clock } from './feature-detail';
import { isWaitingOnYou } from './linkage';
import { answeredAtTerminal, cardHeading, cardKind, splitReason, cardReason, waitedFor } from './waiting-card';

/** The rows of an unlinked session: what waits on you first, then what is driven elsewhere. */
export function panelWaits(states: readonly CohorteFeatureState[]): CohorteFeatureState[] {
  return [...states.filter((s) => isWaitingOnYou(s.waiting.code)), ...states.filter((s) => s.waiting.code === 'elsewhere')];
}

/** What a wait asks, in the words of the card it opens. `held` = the CP4 held from Jira, if any. */
export function waitAsk(state: CohorteFeatureState, held: Cp4Proposal | null): string {
  const kind = cardKind(state);
  if (jiraCp4Takes(kind, held)) return cp4RosterLine(held);
  if (answeredAtTerminal(state)) return 'Checkpoint 2 · at a terminal';
  return cardHeading(kind).label;
}

/** The row's tooltip: the question itself. */
export function waitTitle(state: CohorteFeatureState): string | undefined {
  return splitReason(cardReason(state)).title || undefined;
}

/** FR-7 — `6m` since the checkpoint opened, else since the last update; null for what someone else drives. */
export function waitSince(state: CohorteFeatureState, now: number): string | null {
  if (!isWaitingOnYou(state.waiting.code)) return null;
  return waitedFor(state.feature.checkpoint?.openedAt ?? state.feature.updatedAt, now);
}

/** FR-8 — the one open row after a click: another replaces it, the same one closes it. */
export function toggleOpen(current: string | null, clicked: string): string | null {
  return current === clicked ? null : clicked;
}

/** FR-3 — whether a clamped text really hides something (a pixel of rounding is not a line). */
export function isClipped(el: { scrollHeight: number; clientHeight: number }): boolean {
  return el.scrollHeight - el.clientHeight > 1;
}

/** FR-5 — the Agent output caption: `lead · 17:02` from the tail's header, else `started 17:02`. */
export function driveCaption(tail: readonly string[], startedAt: string | null | undefined, now: number): string | null {
  const header = parseDriveTail(tail).find((l) => l.kind === 'header');
  if (header?.kind === 'header') {
    const at = header.at ? clock(header.at, now) : '';
    return at ? `${header.verb} · ${at}` : header.verb;
  }
  const at = startedAt ? clock(startedAt, now) : '';
  return at ? `started ${at}` : null;
}
