// jira-tickets FR-21 / FR-25 / FR-25d — open New task on *From a ticket*, optionally with one
// ticket selected (the roster footer's **Pick up a ticket**, the Ticket tab's **Add a session to
// <KEY>**, the settings sheet's carry-over). The request is parked, then the modal is opened;
// NewTaskDialog takes it once as it mounts (the settings-request precedent). JI-6 / JI-7 call
// `requestTicketTask`; nothing else in NewTaskDialog needs to change for them.

import type { TicketRef } from '../../../contract/common';
import { useStore } from '../../lib/store';

/** A ticket to select: its detail is fetched by site and key, its row told by site and id. */
export type PickedTicket = Pick<TicketRef, 'id' | 'key'> & { site: string };

export interface TicketTaskRequest {
  /** Absent ⇒ the list alone. */
  ticket?: PickedTicket;
}

let pending: TicketTaskRequest | null = null;

function openNewTask(): void {
  useStore.getState().setNewSessionOpen(true);
}

/** A ticket whose site is unknown cannot be read from Jira (jira-multi-account FR-14): the list alone. */
export function requestTicketTask(ticket?: Pick<TicketRef, 'site' | 'id' | 'key'>, open: () => void = openNewTask): void {
  pending = ticket?.site ? { ticket: { site: ticket.site, id: ticket.id, key: ticket.key } } : {};
  open();
}

/** NewTaskDialog, on mount: the parked request, once. */
export function takeTicketTaskRequest(): TicketTaskRequest | null {
  const p = pending;
  pending = null;
  return p;
}
