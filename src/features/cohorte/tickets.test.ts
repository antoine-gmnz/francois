import { describe, expect, it } from 'vitest';
import { featureState, runRow, ticket, ticketRun } from './cohorte.testutil';
import { groupTickets, missingForValidation, moveSelection, newTicketAction, resolveSelection, visibleTicketIds } from './tickets';

describe('groupTickets', () => {
  it('orders groups by the Cohorte status order, drops empty ones and collapses discussion/rejected', () => {
    const groups = groupTickets(
      [ticket({ id: 'T-3', status: 'rejected' }), ticket({ id: 'T-1', status: 'building' }), ticket({ id: 'T-2', status: 'backlog' }), ticket({ id: 'T-4', status: 'discussion' })],
      {},
    );
    expect(groups.map((g) => g.key)).toEqual(['backlog', 'building', 'discussion', 'rejected']);
    expect(groups.map((g) => g.collapsed)).toEqual([false, false, true, true]);
  });

  it('sorts rows by priority then id, flags waiting and takeable rows', () => {
    const groups = groupTickets(
      [ticket({ id: 'T-9', status: 'backlog', priority: 'low' }), ticket({ id: 'T-8', status: 'backlog', priority: 'high' }), ticket({ id: 'T-7', status: 'backlog', priority: 'high' })],
      { 'T-8': featureState({ code: 'question' }, { id: 'T-8', ticketId: 'T-8' }) },
    );
    const rows = groups.flatMap((g) => g.rows);
    expect(rows.map((r) => r.ticket.id)).toEqual(['T-8', 'T-7', 'T-9']);
    expect(rows.map((r) => r.waiting)).toEqual([true, false, false]);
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

describe('groupTickets — Waiting on you (CL-5)', () => {
  it('puts waiting tickets in a first group and never again in their status', () => {
    const groups = groupTickets(
      [ticket({ id: 'T-1', status: 'building' }), ticket({ id: 'T-2', status: 'building' }), ticket({ id: 'T-3', status: 'checkpoint' }), ticket({ id: 'T-4', status: 'validate' })],
      {
        'T-1': featureState({ code: 'lead' }, { id: 'T-1', ticketId: 'T-1' }),
        'T-3': featureState({ code: 'checkpoint' }, { id: 'T-3', ticketId: 'T-3', checkpoint: { kind: 'cp2', reason: null, openedAt: '' } }),
      },
    );
    expect(groups.map((g) => g.key)).toEqual(['waiting', 'validate', 'building']);
    expect(groups[0].label).toBe('Waiting on you');
    expect(groups[0].collapsed).toBe(false);
    expect(groups[0].rows.map((r) => r.ticket.id)).toEqual(['T-1', 'T-3']);
    expect(groups[2].rows.map((r) => r.ticket.id)).toEqual(['T-2']);
  });

  it('has no waiting group when nothing waits', () => {
    expect(groupTickets([ticket({ status: 'backlog' })], {}).map((g) => g.key)).toEqual(['backlog']);
  });
});

describe('ticket row line + tone', () => {
  it('reads what is happening: violet when it waits, cyan when it runs, quiet otherwise', () => {
    const rows = groupTickets(
      [
        ticket({ id: 'A', status: 'framing' }),
        ticket({ id: 'B', status: 'checkpoint' }),
        ticket({ id: 'C', status: 'building' }),
        ticket({ id: 'D', status: 'validate' }),
        ticket({ id: 'E', status: 'pr' }),
        ticket({ id: 'F', status: 'backlog' }),
      ],
      {
        A: featureState({ code: 'lead' }, { id: 'A', ticketId: 'A', phase: 'framing' }),
        B: featureState({ code: 'question', answerAt: 'terminal' }, { id: 'B', ticketId: 'B', phase: 'cp2' }),
        C: featureState({ code: 'none' }, { id: 'C', ticketId: 'C', phase: 'autopilot' }),
        E: featureState({ code: 'none' }, { id: 'E', ticketId: 'E', phase: 'pr' }),
      },
    ).flatMap((g) => g.rows);
    const by = Object.fromEntries(rows.map((r) => [r.ticket.id, r]));
    expect([by.A.line, by.A.tone]).toEqual(['the lead asks', 'attention']);
    expect([by.B.line, by.B.tone]).toEqual(['checkpoint 2 · answer at a terminal', 'attention']);
    expect([by.C.line, by.C.tone]).toEqual(['autopilot', 'running']);
    expect([by.D.line, by.D.tone]).toEqual(['new — not taken yet', 'idle']);
    expect([by.E.line, by.E.tone]).toEqual(['pr open', 'idle']);
    expect([by.F.line, by.F.tone]).toEqual(['not taken yet', 'idle']);
  });

  it('a running drive reads as running even outside the autopilot', () => {
    const [g] = groupTickets([ticket({ id: 'A', status: 'framing' })], {
      A: featureState({ code: 'none' }, { id: 'A', ticketId: 'A', phase: 'framing' }, { drive: { pid: 1, log: '', running: true, tail: [] } }),
    });
    expect(g.rows[0].tone).toBe('running');
  });
});

describe('visibleTicketIds / moveSelection', () => {
  const groups = groupTickets(
    [ticket({ id: 'T-1', status: 'backlog' }), ticket({ id: 'T-2', status: 'backlog' }), ticket({ id: 'T-3', status: 'rejected' }), ticket({ id: 'T-4', status: 'done' })],
    {},
  );

  it('lists the rows of open groups only, in display order', () => {
    expect(visibleTicketIds(groups, {})).toEqual(['T-1', 'T-2', 'T-4']);
    expect(visibleTicketIds(groups, { done: true, rejected: false })).toEqual(['T-1', 'T-2', 'T-3']);
  });

  it('moves within bounds and starts from the first row', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveSelection(ids, null, 1)).toBe('a');
    expect(moveSelection(ids, 'a', 1)).toBe('b');
    expect(moveSelection(ids, 'c', 1)).toBe('c');
    expect(moveSelection(ids, 'a', -1)).toBe('a');
    expect(moveSelection(ids, 'gone', -1)).toBe('a');
    expect(moveSelection([], 'a', 1)).toBeNull();
  });

  it('resolveSelection keeps a selection that still exists, else falls back to the first row', () => {
    expect(resolveSelection(['a', 'b'], 'b')).toBe('b');
    expect(resolveSelection(['a', 'b'], 'x')).toBe('a');
    expect(resolveSelection([], 'x')).toBeNull();
  });
});

describe('missingForValidation', () => {
  it('asks a feature or a bug for a need and one criterion, as cohorte does', () => {
    expect(missingForValidation({ type: 'feature', need: 'why', criteria: ['a'] })).toBeNull();
    expect(missingForValidation({ type: 'bug', need: ' ', criteria: ['a'] })).toBe('Cohorte asks for a need on a bug.');
    expect(missingForValidation({ type: 'feature', need: 'why', criteria: ['', ' '] })).toBe('Cohorte asks for at least one acceptance criterion on a feature.');
    expect(missingForValidation({})).toBe('Cohorte asks for a need and at least one acceptance criterion on a feature.');
  });

  it('asks a tech ticket for nothing more than its title', () => {
    expect(missingForValidation({ type: 'tech' })).toBeNull();
  });
});

describe('epics and runs (cohorte-run)', () => {
  const run = ticketRun({ tickets: [runRow({ id: 'a' }), runRow({ id: 'b' })] });
  const ts = [ticket({ id: 'billing', title: 'Billing', type: 'epic', status: 'backlog' }), ticket({ id: 'a', parent: 'billing', status: 'backlog' }), ticket({ id: 'z', status: 'backlog' })];
  const by = (runs: Parameters<typeof groupTickets>[2]) => Object.fromEntries(groupTickets(ts, {}, runs).flatMap((g) => g.rows).map((r) => [r.ticket.id, r]));

  it('an epic is never taken, and its line is its tickets or its run', () => {
    expect(by([]).billing).toMatchObject({ canTake: false, line: '1 ticket', tone: 'idle' });
    expect(by([run]).billing).toMatchObject({ canTake: false, line: 'Running · 0 of 2 merged', tone: 'running' });
  });

  it('a ticket of a live run cannot be taken a second time', () => {
    expect(by([run]).a).toMatchObject({ canTake: false, partOf: 'Billing', line: 'part of the run Billing' });
    expect(by([{ ...run, running: false, state: 'stopped' }]).a).toMatchObject({ canTake: true, partOf: null });
    expect(by([run]).z).toMatchObject({ canTake: true, partOf: null });
  });

  it('a dead driver waits on you, in words', () => {
    const rows = groupTickets([ticket({ id: 'T-42' })], { 'T-42': featureState({ code: 'lost', word: 'lost' }) })[0];
    expect(rows).toMatchObject({ key: 'waiting' });
    expect(rows.rows[0]).toMatchObject({ line: 'the driver stopped', tone: 'attention' });
  });

  it('an epic needs its context, no criterion; its action carries no parent nor criteria', () => {
    expect(missingForValidation({ type: 'epic', need: '' })).toBe('Cohorte asks for a need on an epic.');
    expect(missingForValidation({ type: 'epic', need: 'n' })).toBeNull();
    expect(newTicketAction({ title: 'Billing', need: 'n', type: 'epic', criteria: 'x', parent: 'other' })).toEqual({ verb: 'ticket-create', title: 'Billing', need: 'n', type: 'epic' });
    expect(newTicketAction({ title: 'A', need: 'n', type: 'tech', criteria: '', parent: 'billing' })).toEqual({ verb: 'ticket-create', title: 'A', need: 'n', type: 'tech', parent: 'billing' });
  });
});
