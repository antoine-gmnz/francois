// design 12b ("sorted by what wants you"): the roster's SECOND grouping mode.
// Groups are STATES, not projects — so a session parked on an approval can
// never be the fourth row down behind two repos you are not looking at.
//
// roster-groups.ts (grouping by repo, with the project-groups tier above it) is
// untouched and still the other half of the toggle; this module is the state
// half, and deliberately mirrors its shape — a node list, a flattener that
// reproduces the painted order for the keyboard cursor, and its own collapse
// record.

import type { SessionMeta, SessionStatus } from '../../../contract/common';
// roster-group-tier: type-only, so this stays a compile-time-only cycle with
// group-tier.ts (which imports RosterStateNode from here) — erased by tsc,
// no runtime circular import. idle-fold and orchestrator-placement likewise.
import type { RosterGroupTier } from './group-tier';
import type { RosterFold } from './idle-fold';
import type { TreeLine } from './orchestrator-placement';
import type { UnseenTurns } from '../../lib/unseen-turns';

/**
 * The four buckets. `attention` is everything that is stalled ON THE USER —
 * both parked states plus `error`, whose session is equally stuck and equally
 * in need of a look. `archived` is the one terminal state that asks nothing.
 */
export type SessionState = 'attention' | 'running' | 'idle' | 'archived';

/** Painted order — fixed, never data-driven: the point of the mode is that the
 *  loud group is always first. */
export const STATE_ORDER: readonly SessionState[] = ['attention', 'running', 'idle', 'archived'];

export const STATE_LABEL: Record<SessionState, string> = {
  attention: 'needs you',
  running: 'running',
  idle: 'idle',
  archived: 'archived',
};

/**
 * The status each heading takes its colour from, so this file never re-states
 * the contract's STATUS_COLOR map (fleet-board.ts stays the single source).
 * Note this keeps the app's own reading of the palette rather than the mock's
 * hexes: amber means "come here", so the WAITING group is amber and RUNNING
 * takes the accent — the mock has the two the other way round, which would put
 * a second, louder meaning on the accent.
 */
export const STATE_STATUS: Record<SessionState, SessionStatus> = {
  attention: 'awaiting_approval',
  running: 'running',
  idle: 'idle',
  archived: 'done',
};

/** Which bucket a status falls in. Total over SessionStatus. */
export function stateOf(status: SessionStatus): SessionState {
  switch (status) {
    case 'awaiting_approval':
    case 'awaiting_input':
    case 'error':
      return 'attention';
    case 'starting':
    case 'running':
      return 'running';
    case 'idle':
      return 'idle';
    case 'done':
      return 'archived';
    default:
      return 'idle';
  }
}

export interface RosterStateNode {
  /** `state:<state>` — its own key space, shared with nothing else. */
  key: string;
  state: SessionState;
  label: string;
  /** The sessions in this state, wherever they paint — a conductor's running children still count
   *  under RUNNING. What the heading reads, and the fleet pulse with it. */
  count: number;
  sessions: SessionMeta[];
  /** roster-group-tier: FR-7-aware group tiers for this band, or `null` when
   *  suppressed (a single tier) or absent (no tier attached at all — paint
   *  `sessions` flat, exactly as before this feature existed). */
  tiers?: RosterGroupTier[] | null;
  /** FRAN-69: IDLE only, and only while `tiers` is empty (each tier folds on its own). */
  fold?: RosterFold | null;
}

export function stateGroupKey(state: SessionState): string {
  return `state:${state}`;
}

/**
 * Bucket `sessions` by state. Groups come out in STATE_ORDER (not in arrival
 * order like the repo tier — a stable position is what lets the eye go to the
 * top of the pane for "what wants me"), and EMPTY groups are dropped, so a
 * fleet with nothing parked shows no WAITING heading at all.
 *
 * Sessions keep their incoming order inside a bucket, so the roster still
 * tracks whatever order the fleet store imposes rather than inventing a second.
 * The one exception: IDLE rows whose turn finished while you were elsewhere
 * (`unseen`) float to the top of IDLE — they are the ones with news.
 */
export function groupSessionsByState(
  sessions: readonly SessionMeta[],
  unseen?: UnseenTurns,
  /** cohorte-native-v4 FR-35: sessions linked to a waiting Cohorte feature join WAITING ON YOU whatever their own status. */
  forceAttention?: ReadonlySet<string>,
  /** jira-cohorte-bridge FR-9c: a host whose cohorte feature is being driven reads RUNNING — unless its own state is waiting on you or archived. */
  forceRunning?: ReadonlySet<string>,
): RosterStateNode[] {
  const byState = new Map<SessionState, SessionMeta[]>();
  for (const session of sessions) {
    const own = stateOf(session.status);
    const state = forceAttention?.has(session.id) ? 'attention' : forceRunning?.has(session.id) && own === 'idle' ? 'running' : own;
    const bucket = byState.get(state);
    if (bucket) bucket.push(session);
    else byState.set(state, [session]);
  }
  return STATE_ORDER.filter((state) => byState.has(state)).map((state) => ({
    key: stateGroupKey(state),
    state,
    label: STATE_LABEL[state],
    count: byState.get(state)!.length,
    sessions: state === 'idle' && unseen ? floatUnseen(byState.get(state)!, unseen) : byState.get(state)!,
  }));
}

/** `sessions` with the unseen ones first — a stable partition, not a sort. */
function floatUnseen(sessions: SessionMeta[], unseen: UnseenTurns): SessionMeta[] {
  const fresh = sessions.filter((s) => unseen[s.id]);
  if (fresh.length === 0) return sessions;
  return [...fresh, ...sessions.filter((s) => !unseen[s.id])];
}

/** One painted list of rows: a band, or one group tier of it. */
export interface RosterList {
  sessions: SessionMeta[];
  /** FRAN-69: IDLE's `N older` row and what it hides. */
  fold?: RosterFold | null;
}

/** The lists on screen, in painted order — a collapsed band or tier paints nothing. */
function paintedLists(
  nodes: readonly RosterStateNode[],
  collapsed: ReadonlySet<string>,
  collapsedTiers: ReadonlySet<string> | undefined,
): RosterList[] {
  return nodes.flatMap((node): RosterList[] => {
    if (collapsed.has(node.key)) return [];
    // roster-group-tier FR-21: bands -> tiers (FR-3 order) -> sessions (FR-5 order).
    return node.tiers ? node.tiers.filter((tier) => !collapsedTiers?.has(tier.key)) : [node];
  });
}

/** The session rows in painted order, an opened fold's included. */
export function flattenStateGroups(
  nodes: readonly RosterStateNode[],
  collapsed: ReadonlySet<string> = new Set(),
  collapsedTiers?: ReadonlySet<string>,
): SessionMeta[] {
  return paintedLists(nodes, collapsed, collapsedTiers).flatMap((l) => [...l.sessions, ...(l.fold?.open ? l.fold.hidden : [])]);
}

/** cohorte-native-v4 FR-35: a waiting Cohorte feature with no linked session. */
export interface RosterOrphanRef {
  root: string;
  ticket: string;
}

/** An orphan row's cursor id — a prefix no session uuid can carry. */
export function orphanRowId(o: RosterOrphanRef): string {
  return `cohorte-orphan:${o.root}\u0000${o.ticket}`;
}

/**
 * One cursor stop. `id` is unique on screen, which a session id is not: a child waiting on you is a
 * card in NEEDS YOU and a line of its conductor's tree.
 */
export interface RosterCursorRow {
  id: string;
  /** The session the row opens — null for a Cohorte orphan and for a fold. */
  session: SessionMeta | null;
  orphan: RosterOrphanRef | null;
  fold: RosterFold | null;
}

/** A list's cursor stops: each session, its tree's started steps, then the fold and what it opened. */
export function listCursorRows(list: RosterList, trees: ReadonlyMap<string, readonly TreeLine[]> = new Map()): RosterCursorRow[] {
  const rowsOf = (session: SessionMeta): RosterCursorRow[] => [
    { id: session.id, session, orphan: null, fold: null },
    ...(trees.get(session.id) ?? []).flatMap((l) => (l.child ? [{ id: l.id, session: l.child, orphan: null, fold: null }] : [])),
  ];
  const rows = list.sessions.flatMap(rowsOf);
  if (!list.fold) return rows;
  return [...rows, { id: list.fold.id, session: null, orphan: null, fold: list.fold }, ...(list.fold.open ? list.fold.hidden.flatMap(rowsOf) : [])];
}

/**
 * What the keyboard cursor walks: the Cohorte orphan rows first — they are painted
 * atop WAITING ON YOU, which always leads — then every painted list. Orphans are
 * off-screen, so not stops, only while a WAITING ON YOU heading exists and is
 * collapsed; with no waiting session they carry a heading of their own.
 */
export function rosterCursorRows(
  nodes: readonly RosterStateNode[],
  collapsed: ReadonlySet<string> = new Set(),
  collapsedTiers: ReadonlySet<string> | undefined,
  orphans: readonly RosterOrphanRef[],
  trees?: ReadonlyMap<string, readonly TreeLine[]>,
): RosterCursorRow[] {
  const attention = nodes.find((n) => n.state === 'attention');
  const shown = !attention || !collapsed.has(attention.key);
  const head: RosterCursorRow[] = shown ? orphans.map((o) => ({ id: orphanRowId(o), session: null, orphan: o, fold: null })) : [];
  return [...head, ...paintedLists(nodes, collapsed, collapsedTiers).flatMap((l) => listCursorRows(l, trees))];
}

// ---------- collapse record (localStorage, its own key space) ----------

export const COLLAPSED_STATES_KEY = 'francois.collapsedStateGroups';

/**
 * ARCHIVED starts collapsed (the mock shows it as a caret + a count): a finished
 * session asks nothing, and the whole point of the mode is that the rows above
 * it fit without scrolling. Only applied when NOTHING has been persisted — once
 * the user has toggled anything, their record is the whole truth.
 */
export const DEFAULT_COLLAPSED_STATES: readonly string[] = [stateGroupKey('archived')];

/** Pure, exported for tests: malformed input degrades to the default, absent
 *  input IS the default. */
export function parseCollapsedStates(raw: string | null): Set<string> {
  if (raw === null) return new Set(DEFAULT_COLLAPSED_STATES);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set(DEFAULT_COLLAPSED_STATES);
    return new Set(parsed.filter((k): k is string => typeof k === 'string'));
  } catch {
    return new Set(DEFAULT_COLLAPSED_STATES);
  }
}

export function loadCollapsedStates(): Set<string> {
  try {
    return parseCollapsedStates(localStorage.getItem(COLLAPSED_STATES_KEY));
  } catch {
    return new Set(DEFAULT_COLLAPSED_STATES);
  }
}

export function persistCollapsedStates(keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(COLLAPSED_STATES_KEY, JSON.stringify([...keys]));
  } catch {
    /* ignore */
  }
}
