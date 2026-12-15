// cohorte-native-v4 FR-37 — the Cohorte actions menu: each item is a `/cohorte-*`
// slash command sent as the first message of a session. Pure data + two guards.

import type { CohorteTicket, CohorteTicketRun } from '../../../contract/cohorte-native-v4';
import type { CohorteStoreState } from '../../lib/cohorteStore';
import { liveRunOf } from './runs';

export interface CohorteMenuItem {
  id: 'ticket' | 'plan' | 'spec' | 'check' | 'init';
  label: string;
  hint: string;
  slash: string;
  /** the command takes a ticket id (`/cohorte-plan <ticket>`) */
  needsTicket: boolean;
}

export const MENU_ITEMS: readonly CohorteMenuItem[] = [
  { id: 'ticket', label: 'Talk to the product owner', hint: 'an idea or a bug', slash: '/cohorte-ticket', needsTicket: false },
  { id: 'plan', label: 'Frame a ticket', hint: 'pick a ticket', slash: '/cohorte-plan', needsTicket: true },
  { id: 'spec', label: 'Write a spec or a bug patch', hint: 'freeze the what', slash: '/cohorte-spec', needsTicket: false },
  { id: 'check', label: 'Check the setup', hint: 'find what is wrong', slash: '/cohorte-check', needsTicket: false },
];

/** Settings · Cohorte offers this when a project is not set up (FR-38); it is not in the menu. */
export const INIT_ITEM: CohorteMenuItem = { id: 'init', label: 'Set up Cohorte', hint: 'initialise the pipeline', slash: '/cohorte-setup', needsTicket: false };

const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The message to send, or null when a ticket is required and missing / malformed (a ticket id is never free text). */
export function slashCommand(item: CohorteMenuItem, ticket?: string | null): string | null {
  if (!item.needsTicket) return item.slash;
  return ticket && TICKET_ID.test(ticket) ? `${item.slash} ${ticket}` : null;
}

/** The tickets a ticket-taking item offers. */
export function pickableTickets(item: CohorteMenuItem, tickets: readonly CohorteTicket[], runs: readonly CohorteTicketRun[] = []): CohorteTicket[] {
  if (item.id === 'plan') {
    const open = (t: CohorteTicket) => t.status === 'validate' || t.status === 'backlog' || t.status === 'framing';
    return tickets.filter((t) => t.type !== 'epic' && open(t) && !liveRunOf(runs, t.id));
  }
  return [];
}

/** Ctrl/Cmd+Shift+C. */
/** ⌘⇧C with no project in scope (All projects, no session): the toast it shows. */
export const NO_PROJECT_FOR_ACTIONS = 'Cohorte actions run in a project — choose one in the project menu first.';

export function isActionsCombo(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return e.key.toLowerCase() === 'c' && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey;
}

/** FR-37: `Alt` held sends into the focused idle session instead of starting a new one. */
export function targetMode(opts: { alt: boolean; focusedIdleSession: boolean }): 'new' | 'focused' {
  return opts.alt && opts.focusedIdleSession ? 'focused' : 'new';
}

/** Shared empty lists: a per-call `[]` is a new snapshot every render, which zustand v5 loops on. */
const NO_TICKETS: CohorteTicket[] = [];
const NO_RUNS: CohorteTicketRun[] = [];

/** Store selector: the runs of the menu's root, as stable as its tickets. */
export function selectMenuRuns(s: Pick<CohorteStoreState, 'menu' | 'roots'>): CohorteTicketRun[] {
  const root = s.menu?.root;
  return (root ? s.roots[root]?.runs : undefined) ?? NO_RUNS;
}

/** Store selector: the tickets of the menu's root — a stable reference whenever there are none. */
export function selectMenuTickets(s: Pick<CohorteStoreState, 'menu' | 'roots'>): CohorteTicket[] {
  const root = s.menu?.root;
  return (root ? s.roots[root]?.tickets : undefined) ?? NO_TICKETS;
}
