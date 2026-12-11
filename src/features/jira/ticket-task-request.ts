// jira-tickets FR-21 / FR-25 / FR-25d — open New task on *From a ticket*, optionally with one
// ticket selected (the roster footer's **Pick up a ticket**, the Ticket tab's **Add a session to
// <KEY>**, the settings sheet's carry-over). The request is parked, then the modal is opened;
// NewTaskDialog takes it once as it mounts (the settings-request precedent). JI-6 / JI-7 call
// `requestTicketTask`; nothing else in NewTaskDialog needs to change for them.

import type { JiraKey } from '../../../contract/common';
import { useStore } from '../../lib/store';

export interface TicketTaskRequest {
  /** The ticket to select (its detail is fetched by key); absent ⇒ the list alone. */
  key?: JiraKey;
}

let pending: TicketTaskRequest | null = null;

function openNewTask(): void {
  useStore.getState().setNewSessionOpen(true);
}

export function requestTicketTask(key?: JiraKey, open: () => void = openNewTask): void {
  pending = key ? { key } : {};
  open();
}

/** NewTaskDialog, on mount: the parked request, once. */
export function takeTicketTaskRequest(): TicketTaskRequest | null {
  const p = pending;
  pending = null;
  return p;
}
