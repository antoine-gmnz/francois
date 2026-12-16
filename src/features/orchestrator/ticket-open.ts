// jira-epic-cohorte brief 74a — where a ticket card's **Open** leads, and the name FR-40's line uses.

import type { FleetState } from '../../../contract/orchestrator';
import type { FleetCard } from '../../lib/fleet-cards';
import { openFeature, openTickets } from '../cohorte/actions';
import { openChild } from './open-child';

/** Its session if it has one, else cohorte's view of the ticket, else its Tickets list. */
export function openTicket(card: FleetCard): void {
  const t = card.step.step.ticket;
  if (card.child) openChild(card.child.id);
  else if (t?.cohorteId) openFeature(t.root, t.cohorteId);
  else if (t) openTickets(t.root);
}

/** The Jira key of the fleet's ticket filed as `cohorteId`, else that id (FR-40's line). */
export function keyOf(fleet: FleetState, cohorteId: string): string {
  return fleet.steps.find((s) => s.step.ticket?.cohorteId === cohorteId)?.step.ticket?.ref.key ?? cohorteId;
}
