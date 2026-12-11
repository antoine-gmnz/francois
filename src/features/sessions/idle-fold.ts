// FRAN-69 (Figma rules 407:42336, "Older idle sessions") — IDLE shows its 5 most recent sessions
// per painted list (the band, or each group tier), the rest fold into one `N older · 3d – 3w` row
// that opens in place.
//
// What is counted is a UNIT: a top-level row with the rows nested under it, which always travel
// together. "Most recent" picks WHICH units stay; the roster keeps painting them in its own order.
// Finished turns you have not looked at count as more recent than anything else. Never folded, on
// top of the five: the open session, one held in a pane, and the keyboard cursor's row (`keep`).
// An OPEN fold hides nothing, so it exempts nothing either: lifting a row out of it as the cursor or
// a click lands there would move it from under you.

import { formatRelativeTime } from '../../../contract/fleet-board';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { UnseenTurns } from '../../lib/unseen-turns';
import type { TreeLine } from './orchestrator-placement';
import type { RosterStateNode } from './state-groups';

export const IDLE_FOLD_CAP = 5;

export interface RosterFold {
  /** `fold:<band or tier key>` — its cursor id, and its slot in the persisted record. */
  id: string;
  hidden: SessionMeta[];
  open: boolean;
}

export interface IdleFoldOptions {
  /** Session ids (or cursor row ids) that must stay on screen. */
  keep: ReadonlySet<string>;
  unseen: UnseenTurns;
  /** Rows nested under the row before them (jira tickets). */
  nested: ReadonlySet<SessionId>;
  trees: ReadonlyMap<SessionId, readonly TreeLine[]>;
  /** Fold ids the user opened. */
  opened: ReadonlySet<string>;
  cap?: number;
}

/** Splits one painted list; `fold` is null when everything fits. */
export function foldIdleList(
  sessions: SessionMeta[],
  id: string,
  { keep, unseen, nested, trees, opened, cap = IDLE_FOLD_CAP }: IdleFoldOptions,
): { sessions: SessionMeta[]; fold: RosterFold | null } {
  const units: SessionMeta[][] = [];
  for (const s of sessions) {
    if (nested.has(s.id) && units.length > 0) units[units.length - 1].push(s);
    else units.push([s]);
  }
  if (units.length <= cap) return { sessions, fold: null };

  const isFresh = (unit: SessionMeta[]) => unit.some((s) => unseen[s.id]);
  const at = (unit: SessionMeta[]) => Math.max(...unit.map((s) => s.lastActivityAt));
  const recent = new Set(
    [...units].sort((a, b) => Number(isFresh(b)) - Number(isFresh(a)) || at(b) - at(a)).slice(0, cap),
  );
  const open = opened.has(id);
  const isKept = (unit: SessionMeta[]) =>
    !open && unit.some((s) => keep.has(s.id) || (trees.get(s.id) ?? []).some((l) => keep.has(l.id) || (l.child !== null && keep.has(l.child.id))));

  const shown: SessionMeta[] = [];
  const hidden: SessionMeta[] = [];
  for (const unit of units) (recent.has(unit) || isKept(unit) ? shown : hidden).push(...unit);
  if (hidden.length === 0) return { sessions, fold: null };
  return { sessions: shown, fold: { id, hidden, open } };
}

/** Folds IDLE — each of its tiers when it has any, the flat band otherwise. Other bands never fold. */
export function foldIdle(nodes: readonly RosterStateNode[], options: IdleFoldOptions): RosterStateNode[] {
  return nodes.map((node) => {
    if (node.state !== 'idle') return node;
    if (node.tiers) return { ...node, tiers: node.tiers.map((tier) => ({ ...tier, ...foldIdleList(tier.sessions, `fold:${tier.key}`, options) })) };
    return { ...node, ...foldIdleList(node.sessions, `fold:${node.key}`, options) };
  });
}

/** `3d`, `2w` — the row's own ages, with weeks once days stop being readable. */
export function foldAge(then: number, now: number): string {
  const days = Math.floor(Math.max(0, now - then) / 86_400_000);
  return days >= 7 ? `${Math.floor(days / 7)}w` : formatRelativeTime(then, now);
}

/** `3d – 3w`, newest to oldest; one age when both ends read the same. */
export function foldRange(hidden: readonly SessionMeta[], now: number): string {
  const times = hidden.map((s) => s.lastActivityAt);
  const newest = foldAge(Math.max(...times), now);
  const oldest = foldAge(Math.min(...times), now);
  return newest === oldest ? newest : `${newest} – ${oldest}`;
}

// ---------- the record of opened folds (localStorage, like the headings' own) ----------

export const OPENED_FOLDS_KEY = 'francois.openedRosterFolds';

/** Absent or malformed ⇒ everything folded, the default. */
export function parseOpenedFolds(raw: string | null): Set<string> {
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

export function loadOpenedFolds(): Set<string> {
  try {
    return parseOpenedFolds(localStorage.getItem(OPENED_FOLDS_KEY));
  } catch {
    return new Set();
  }
}

export function persistOpenedFolds(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(OPENED_FOLDS_KEY, JSON.stringify([...ids]));
  } catch {
    /* ignore */
  }
}
