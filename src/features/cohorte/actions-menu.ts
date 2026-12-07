// cohorte-native-v4 FR-37 — the Cohorte actions menu: each item is a `/cohorte-*`
// slash command sent as the first message of a session. Pure data + two guards.

import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import type { CohorteStoreState } from '../../lib/cohorteStore';

export interface CohorteMenuItem {
  id: 'po' | 'lead' | 'brainstorm' | 'spec' | 'patch' | 'loop' | 'doctor' | 'init';
  label: string;
  hint: string;
  slash: string;
  /** the command takes a ticket id (`/cohorte-lead <ticket>`, `/cohorte-loop <id>`) */
  needsTicket: boolean;
}

export const MENU_ITEMS: readonly CohorteMenuItem[] = [
  { id: 'po', label: 'Talk to the product owner', hint: 'a new idea', slash: '/cohorte-po', needsTicket: false },
  { id: 'lead', label: 'Frame a ticket', hint: 'pick a ticket', slash: '/cohorte-lead', needsTicket: true },
  { id: 'brainstorm', label: 'Brainstorm', hint: 'explore options', slash: '/cohorte-brainstorm', needsTicket: false },
  { id: 'spec', label: 'Write a spec', hint: 'freeze the what', slash: '/cohorte-spec', needsTicket: false },
  { id: 'patch', label: 'Patch a bug', hint: 'small fix', slash: '/cohorte-patch', needsTicket: false },
  { id: 'loop', label: 'Loop a feature', hint: 'pick a feature', slash: '/cohorte-loop', needsTicket: true },
  { id: 'doctor', label: 'Doctor', hint: 'check the setup', slash: '/cohorte-doctor', needsTicket: false },
];

/** Settings · Cohorte offers this when a project is not set up (FR-38); it is not in the menu. */
export const INIT_ITEM: CohorteMenuItem = { id: 'init', label: 'Set up Cohorte', hint: 'initialise the pipeline', slash: '/cohorte-init-pipeline', needsTicket: false };

const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The message to send, or null when a ticket is required and missing / malformed (a ticket id is never free text). */
export function slashCommand(item: CohorteMenuItem, ticket?: string | null): string | null {
  if (!item.needsTicket) return item.slash;
  return ticket && TICKET_ID.test(ticket) ? `${item.slash} ${ticket}` : null;
}

/** The tickets a ticket-taking item offers. */
export function pickableTickets(item: CohorteMenuItem, tickets: readonly CohorteTicket[]): CohorteTicket[] {
  if (item.id === 'lead') return tickets.filter((t) => t.status === 'validate' || t.status === 'backlog' || t.status === 'framing');
  if (item.id === 'loop') return tickets.filter((t) => t.status !== 'done' && t.status !== 'rejected' && t.status !== 'discussion');
  return [];
}

/** Ctrl/Cmd+Shift+C. */
export function isActionsCombo(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return e.key.toLowerCase() === 'c' && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey;
}

/** FR-37: `Alt` held sends into the focused idle session instead of starting a new one. */
export function targetMode(opts: { alt: boolean; focusedIdleSession: boolean }): 'new' | 'focused' {
  return opts.alt && opts.focusedIdleSession ? 'focused' : 'new';
}

/** Shared empty list: a per-call `[]` is a new snapshot every render, which zustand v5 loops on. */
const NO_TICKETS: CohorteTicket[] = [];

/** Store selector: the tickets of the menu's root — a stable reference whenever there are none. */
export function selectMenuTickets(s: Pick<CohorteStoreState, 'menu' | 'roots'>): CohorteTicket[] {
  const root = s.menu?.root;
  return (root ? s.roots[root]?.tickets : undefined) ?? NO_TICKETS;
}
