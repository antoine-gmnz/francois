// What every roster row needs whatever its shape — built once in Sidebar.tsx, handed down whole.

import type { PickMode } from './bulk-removal';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { SessionDerived } from '../../../contract/fleet-board';
import type { PullSummary } from '../../../contract/github-page';
import type { ProjectHue } from '../../lib/project-tile';
import type { CohorteRosterModel } from '../cohorte/linkage';
import type { RosterPlacement, TreeLine } from './orchestrator-placement';
import type { RosterMotionKind } from './roster-motion';

export interface TileIdentity {
  monogram: string;
  hue: ProjectHue;
}

export interface PaneBadge {
  label: string;
  /** The pane you are working in — the one that reads cyan. */
  focused: boolean;
}

export interface RosterRowContext {
  home: string;
  now: number;
  /** fleet-board's per-session figures — diff totals, running subagents. */
  derived: ReadonlyMap<string, SessionDerived>;
  /** The id of the row under the keyboard cursor (rosterCursorRows), or null. */
  cursorId: string | null;
  activeSessionId: string | null;
  tileOf: (session: SessionMeta) => TileIdentity;
  /** The same tile for a folder — a Cohorte feature with no session. */
  tileOfRoot: (root: string) => TileIdentity;
  /** The repo label for a session — a tag only when the roster holds more than one project (12b). */
  projectLabelOf: (session: SessionMeta) => string | null;
  /** FRAN-57: the account this session's PROJECT defaults to, or undefined —
   *  decides whether the row carries a provider mark (only when off-default). */
  projectAccountIdOf: (session: SessionMeta) => string | undefined;
  paneOf: (session: SessionMeta) => PaneBadge | null;
  /** session id → the open/draft PR on its branch (useRosterPulls). */
  pulls: ReadonlyMap<string, PullSummary>;
  /** A plain click opens; Ctrl/Cmd or Shift picks the row for a bulk action instead. */
  onSelect: (id: SessionId, pick?: PickMode) => void;
  /** The rows picked for a bulk action. */
  pickedIds: ReadonlySet<string>;
  /** Opens an orchestrator's Conductor, whatever tab the pane was on. */
  onReviewPlan: (id: SessionId) => void;
  onContext: (id: SessionId, x: number, y: number) => void;
  /** cohorte-native-v4 FR-35. */
  cohorte: CohorteRosterModel;
  /** orchestrator FR-20 as amended by FRAN-70: the trees and the `via` lines. */
  placement: RosterPlacement;
  /** The orchestrator cards folded shut (tree-fold.ts), and their trees as painted. */
  collapsedTrees: ReadonlySet<SessionId>;
  paintedTrees: ReadonlyMap<SessionId, readonly TreeLine[]>;
  onToggleTree: (id: SessionId) => void;
  /** jira-tickets FR-25: rows nested under their ticket's lead (they read as plain rows). */
  ticketNested: ReadonlySet<string>;
  /** jira-tickets FR-25: Jira is set up — a row without a ticket says *No ticket*. */
  ticketMode: boolean;
  /** FRAN-72: what just happened to a row, for its one-off animation. */
  motionOf: (id: string) => RosterMotionKind | null;
}

/** The row's fill and ring: its ask's tint, the open session, the keyboard cursor, a fresh entry. */
export function rowClassNames(
  session: SessionMeta,
  ctx: RosterRowContext,
  tone: 'attention' | 'danger' | null,
  motion: RosterMotionKind | null,
): string {
  const names = ['roster-row'];
  if (tone) names.push(`roster-row--${tone}`);
  if (session.id === ctx.activeSessionId || ctx.paneOf(session)) names.push('roster-row--selected');
  if (session.id === ctx.cursorId) names.push('roster-row--cursor');
  if (ctx.pickedIds.has(session.id)) names.push('roster-row--picked');
  if (motion === 'attention') names.push('roster-row--entering');
  return names.join(' ');
}
