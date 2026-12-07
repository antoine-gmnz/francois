// cohorte-native-v4 FR-33 — the Tickets list: rows grouped by Cohorte status.

import type { CohorteAction, CohorteFeatureState, CohorteTicket, CohorteTicketStatus } from '../../../contract/cohorte-native-v4';
import { isWaitingOnYou } from './linkage';

export const TICKET_ORDER: readonly CohorteTicketStatus[] = [
  'validate',
  'backlog',
  'framing',
  'building',
  'checkpoint',
  'pr',
  'acceptance',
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
  acceptance: 'acceptance',
  done: 'done',
  discussion: 'discussion',
  rejected: 'rejected',
};

const COLLAPSED: ReadonlySet<CohorteTicketStatus> = new Set(['discussion', 'rejected']);
const PRIORITY = { high: 0, medium: 1, low: 2 } as const;

export interface TicketRow {
  ticket: CohorteTicket;
  feature: CohorteFeatureState | null;
  waiting: boolean;
  /** Only a backlog ticket can be taken. */
  canTake: boolean;
}

export interface TicketGroup {
  status: CohorteTicketStatus;
  label: string;
  collapsed: boolean;
  rows: TicketRow[];
}

export function groupTickets(tickets: readonly CohorteTicket[], features: Readonly<Record<string, CohorteFeatureState>>): TicketGroup[] {
  const byStatus = new Map<CohorteTicketStatus, TicketRow[]>();
  for (const ticket of tickets) {
    const feature = features[ticket.id] ?? null;
    const row: TicketRow = { ticket, feature, waiting: feature ? isWaitingOnYou(feature.waiting.code) : false, canTake: ticket.status === 'backlog' };
    const bucket = byStatus.get(ticket.status);
    if (bucket) bucket.push(row);
    else byStatus.set(ticket.status, [row]);
  }
  return TICKET_ORDER.filter((s) => byStatus.has(s)).map((status) => ({
    status,
    label: LABEL[status],
    collapsed: COLLAPSED.has(status),
    rows: byStatus.get(status)!.sort((a, b) => PRIORITY[a.ticket.priority] - PRIORITY[b.ticket.priority] || a.ticket.id.localeCompare(b.ticket.id)),
  }));
}

/** FR-33: the `ticket create --status validate` action from the sheet's fields, or null without a title. */
export function newTicketAction(f: { title: string; need: string; type: 'feature' | 'bug' | 'tech'; criteria: string }): CohorteAction | null {
  const title = f.title.trim();
  if (!title) return null;
  const need = f.need.trim();
  const criteria = f.criteria.split('\n').map((l) => l.trim()).filter(Boolean);
  return { verb: 'ticket-create', title, ...(need ? { need } : {}), type: f.type, ...(criteria.length ? { criteria } : {}) };
}

