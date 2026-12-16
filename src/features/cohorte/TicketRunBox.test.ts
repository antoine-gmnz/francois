import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCohorteStore } from '../../lib/cohorteStore';
import { runRow, ticket, ticketRun } from './cohorte.testutil';
import { EpicRun, RunLine } from './TicketRunBox';
import { groupTickets } from './tickets';
import TicketSummary from './TicketSummary';

const ROOT = '/r';
const epic = ticket({ id: 'billing', title: 'Billing', type: 'epic', status: 'backlog', key: 'ORB-400' });
const a = ticket({ id: 'a', title: 'Invoice model', parent: 'billing', status: 'backlog' });
const b = ticket({ id: 'b', title: 'Send invoices', parent: 'billing', status: 'backlog', dependsOn: ['a'] });
const none = () => {};

beforeEach(() => {
  useCohorteStore.setState({ roots: {} });
  useCohorteStore.getState().applyEvent({ type: 'snapshot', root: ROOT, tickets: [epic, a, b], features: {}, provider: 'markdown' });
});
// static rendering reads the store's initial state, so the rows are passed in and the store is set up through it
const initial = () => Object.assign(useCohorteStore.getInitialState(), { roots: useCohorteStore.getState().roots });
const summary = (id: string, runs = [ticketRun()].slice(1)) => {
  const row = groupTickets([epic, a, b], {}, runs).flatMap((g) => g.rows).find((r) => r.ticket.id === id)!;
  return renderToStaticMarkup(createElement(TicketSummary, { root: ROOT, row, onTake: none, onSelect: none }));
};

describe('the Run box', () => {
  it('an epic offers Run, never Take, and says what a run starts', () => {
    initial();
    const html = summary('billing');
    expect(html).toContain('Run this epic');
    expect(html).toContain('one Claude session per stage');
    expect(html).toContain('ORB-400');
    expect(html).toContain('after Invoice model');
    expect(html).not.toContain('>Take<');
  });

  it('a ticket of a live run says so instead of offering Take', () => {
    initial();
    expect(summary('a')).toContain('>Take<');
    const html = summary('a', [ticketRun({ tickets: [runRow({ id: 'a' })] })]);
    expect(html).not.toContain('>Take<');
    expect(html).toContain('Part of the run Billing');
  });

  it('shows the tickets, a push that failed, and Continue when nothing would start the next one', () => {
    const run = ticketRun({ running: false, state: 'waiting', trackerError: 'a: not connected', tickets: [runRow({ id: 'a', state: 'shipped' }), runRow({ id: 'b', title: 'Send invoices', state: 'ready' })] });
    useCohorteStore.getState().applyEvent({ type: 'runs.changed', root: ROOT, runs: [run] });
    initial();
    const html = renderToStaticMarkup(createElement(EpicRun, { root: ROOT, epic: 'billing' }));
    expect(html).toContain('1 ticket can start');
    expect(html).toContain('Continue the run');
    expect(html).toContain('not connected');
    expect(renderToStaticMarkup(createElement(RunLine, { root: ROOT, run, onEpic: none }))).toContain('Run · Billing');
  });
});
