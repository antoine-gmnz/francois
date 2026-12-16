// cohorte-native-v4 FR-33 — the Tickets list: rows grouped by Cohorte status.
// cohorte-tickets-panel (FRAN-80, CL-5) — a "Waiting on you" group first, a second line per row
// saying what is happening (and in which tone), and the keyboard selection. Pure.

import type { CohorteAction, CohorteFeatureState, CohorteTicket, CohorteTicketRun, CohorteTicketStatus } from '../../../contract/cohorte-native-v4';
import { stageLabel } from './host-line';
import { isWaitingOnYou } from './linkage';
import { epicChildren, liveRunOf, runHeadline, runOfEpic, runTitle } from './runs';
import { answeredAtTerminal, cardKind } from './waiting-card';

export const TICKET_ORDER: readonly CohorteTicketStatus[] = [
  'validate',
  'backlog',
  'framing',
  'building',
  'checkpoint',
  'pr',
  'done',
  'discussion',
  'rejected',
];

const LABEL: Record<CohorteTicketStatus, string> = {
  validate: 'validate',
  backlog: 'backlog',
  framing: 'framing',
  building: 'building',
  checkpoint: 'checkpoint',
  pr: 'pr',
  done: 'done',
  discussion: 'discussion',
  rejected: 'rejected',
};

const COLLAPSED: ReadonlySet<CohorteTicketStatus> = new Set(['discussion', 'rejected']);
const PRIORITY = { high: 0, medium: 1, low: 2 } as const;

/** violet = blocked on you, cyan = being driven, quiet otherwise. */
export type TicketTone = 'attention' | 'running' | 'idle';

export interface TicketRow {
  ticket: CohorteTicket;
  feature: CohorteFeatureState | null;
  waiting: boolean;
  /** Only a backlog ticket can be taken: never an epic, nor a ticket a live run starts itself. */
  canTake: boolean;
  /** The live run this ticket belongs to, by name. */
  partOf: string | null;
  /** The row's second line after the id: what is happening to the ticket. */
  line: string;
  tone: TicketTone;
}

/** `waiting` is the Waiting-on-you group; every other key is a Cohorte status. */
export type TicketGroupKey = 'waiting' | CohorteTicketStatus;

export interface TicketGroup {
  key: TicketGroupKey;
  label: string;
  collapsed: boolean;
  rows: TicketRow[];
}

const RUNNING_PHASES = new Set(['autopilot', 'shipping']);

function waitingLine(state: CohorteFeatureState): string {
  const kind = cardKind(state);
  switch (kind) {
    case 'lead':
      return 'the lead asks';
    case 'merge':
      return 'ready to merge';
    case 'failed':
      return 'failed';
    case 'lost':
      return 'the driver stopped';
    case 'elsewhere':
    case 'other':
    case 'none':
      return state.waiting.word.trim() || 'waiting on you';
    default: {
      const cp = `checkpoint ${kind.slice(2)}`;
      if (answeredAtTerminal(state)) return `${cp} · answer at a terminal`;
      return state.waiting.code === 'question' ? `${cp} · question` : cp;
    }
  }
}

function epicFacts(epic: CohorteTicket, tickets: readonly CohorteTicket[], runs: readonly CohorteTicketRun[]): Pick<TicketRow, 'waiting' | 'line' | 'tone'> {
  const run = runOfEpic(runs, epic.id);
  if (run) {
    const head = runHeadline(run);
    return { waiting: false, line: `${head.label} · ${head.detail}`, tone: head.tone === 'attention' || head.tone === 'running' ? head.tone : 'idle' };
  }
  const n = epicChildren(tickets, epic.id).length;
  return { waiting: false, line: n === 1 ? '1 ticket' : `${n} tickets`, tone: 'idle' };
}

function rowFacts(ticket: CohorteTicket, feature: CohorteFeatureState | null, partOf: string | null): Pick<TicketRow, 'waiting' | 'line' | 'tone'> {
  if (!feature && partOf) return { waiting: false, line: `part of the run ${partOf}`, tone: 'idle' };
  if (!feature) {
    const line = ticket.status === 'validate' ? 'new — not taken yet' : ticket.status === 'backlog' ? 'not taken yet' : ticket.status;
    return { waiting: false, line, tone: 'idle' };
  }
  if (isWaitingOnYou(feature.waiting.code)) return { waiting: true, line: waitingLine(feature), tone: 'attention' };
  const f = feature.feature;
  if (feature.drive?.running || RUNNING_PHASES.has(f.phase)) return { waiting: false, line: stageLabel(f), tone: 'running' };
  return { waiting: false, line: f.phase === 'pr' ? 'pr open' : f.phase, tone: 'idle' };
}

const byPriority = (a: TicketRow, b: TicketRow) => PRIORITY[a.ticket.priority] - PRIORITY[b.ticket.priority] || a.ticket.id.localeCompare(b.ticket.id);

/** Groups in display order: Waiting on you first, then the Cohorte statuses. A waiting ticket is listed once. */
export function groupTickets(tickets: readonly CohorteTicket[], features: Readonly<Record<string, CohorteFeatureState>>, runs: readonly CohorteTicketRun[] = []): TicketGroup[] {
  const waiting: TicketRow[] = [];
  const byStatus = new Map<CohorteTicketStatus, TicketRow[]>();
  for (const ticket of tickets) {
    const feature = features[ticket.id] ?? null;
    const run = liveRunOf(runs, ticket.id);
    const partOf = run && runTitle(run);
    const epic = ticket.type === 'epic';
    const facts = epic ? epicFacts(ticket, tickets, runs) : rowFacts(ticket, feature, partOf);
    const row: TicketRow = { ticket, feature, canTake: !epic && !partOf && ticket.status === 'backlog', partOf, ...facts };
    if (row.waiting) {
      waiting.push(row);
      continue;
    }
    const bucket = byStatus.get(ticket.status);
    if (bucket) bucket.push(row);
    else byStatus.set(ticket.status, [row]);
  }
  const groups: TicketGroup[] = waiting.length ? [{ key: 'waiting', label: 'Waiting on you', collapsed: false, rows: waiting.sort(byPriority) }] : [];
  for (const status of TICKET_ORDER) {
    const rows = byStatus.get(status);
    if (rows) groups.push({ key: status, label: LABEL[status], collapsed: COLLAPSED.has(status), rows: rows.sort(byPriority) });
  }
  return groups;
}

/** The ticket ids ↑/↓ walk through: the rows of the groups that are open, in display order. */
export function visibleTicketIds(groups: readonly TicketGroup[], collapsed: Readonly<Partial<Record<TicketGroupKey, boolean>>>): string[] {
  return groups.filter((g) => !(collapsed[g.key] ?? g.collapsed)).flatMap((g) => g.rows.map((r) => r.ticket.id));
}

/** The selection after ↑ (-1) / ↓ (+1); clamps at both ends, and starts from the first row. */
export function moveSelection(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))];
}

/** The selected ticket the panel shows: the chosen one while it is still listed, else the first row. */
export function resolveSelection(ids: readonly string[], chosen: string | null): string | null {
  if (chosen !== null && ids.includes(chosen)) return chosen;
  return ids[0] ?? null;
}

/**
 * What `cohorte ticket create --status validate` would refuse, in plain words; null when complete.
 * A feature or a bug goes to its requester with a need and at least one criterion; a tech ticket
 * needs only its title, an epic its context. Francois says so before sending, and never writes a criterion itself.
 */
export function missingForValidation(t: { type?: string; need?: string; criteria?: readonly string[] }): string | null {
  if (t.type === 'tech') return null;
  const noNeed = !t.need?.trim();
  const noCriteria = t.type !== 'epic' && !t.criteria?.some((c) => c.trim() !== '');
  if (!noNeed && !noCriteria) return null;
  const what = noNeed && noCriteria ? 'a need and at least one acceptance criterion' : noNeed ? 'a need' : 'at least one acceptance criterion';
  return `Cohorte asks for ${what} on ${t.type === 'epic' ? 'an' : 'a'} ${t.type ?? 'feature'}.`;
}

/** FR-33: the `ticket create --status validate` action from the sheet's fields, or null without a title. */
export function newTicketAction(f: { title: string; need: string; type: CohorteTicket['type']; criteria: string; parent?: string }): CohorteAction | null {
  const title = f.title.trim();
  if (!title) return null;
  const need = f.need.trim();
  const base = { verb: 'ticket-create' as const, title, ...(need ? { need } : {}), type: f.type };
  // an epic has neither criteria nor a parent: what the form still holds of them is not sent
  if (f.type === 'epic') return base;
  const criteria = f.criteria.split('\n').map((l) => l.trim()).filter(Boolean);
  return { ...base, ...(criteria.length ? { criteria } : {}), ...(f.parent ? { parent: f.parent } : {}) };
}

