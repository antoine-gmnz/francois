import { describe, expect, it } from 'vitest';
import { featureState, ticket } from './cohorte.testutil';
import { groupTickets, newTicketAction } from './tickets';

describe('groupTickets', () => {
  it('orders groups by the Cohorte status order, drops empty ones and collapses discussion/rejected', () => {
    const groups = groupTickets(
      [ticket({ id: 'T-3', status: 'rejected' }), ticket({ id: 'T-1', status: 'building' }), ticket({ id: 'T-2', status: 'backlog' }), ticket({ id: 'T-4', status: 'discussion' })],
      {},
    );
    expect(groups.map((g) => g.status)).toEqual(['backlog', 'building', 'discussion', 'rejected']);
    expect(groups.map((g) => g.collapsed)).toEqual([false, false, true, true]);
  });

  it('sorts rows by priority then id, flags waiting and takeable rows', () => {
    const groups = groupTickets(
      [ticket({ id: 'T-9', status: 'backlog', priority: 'low' }), ticket({ id: 'T-8', status: 'backlog', priority: 'high' }), ticket({ id: 'T-7', status: 'backlog', priority: 'high' })],
      { 'T-8': featureState({ code: 'question' }, { id: 'T-8', ticketId: 'T-8' }) },
    );
    const rows = groups[0].rows;
    expect(rows.map((r) => r.ticket.id)).toEqual(['T-7', 'T-8', 'T-9']);
    expect(rows.map((r) => r.waiting)).toEqual([false, true, false]);
    expect(rows.every((r) => r.canTake)).toBe(true);
    expect(groupTickets([ticket({ status: 'building' })], {})[0].rows[0].canTake).toBe(false);
  });
});

describe('newTicketAction', () => {
  it('needs a title and trims the rest', () => {
    expect(newTicketAction({ title: '  ', need: '', type: 'feature', criteria: '' })).toBeNull();
    expect(newTicketAction({ title: ' Dark mode ', need: ' n ', type: 'bug', criteria: ' a \n\n b ' })).toEqual({
      verb: 'ticket-create',
      title: 'Dark mode',
      need: 'n',
      type: 'bug',
      criteria: ['a', 'b'],
    });
    expect(newTicketAction({ title: 'x', need: '', type: 'tech', criteria: '' })).toEqual({ verb: 'ticket-create', title: 'x', type: 'tech' });
  });
});
