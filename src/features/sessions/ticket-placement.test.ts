// jira-tickets FR-25 (JI-6) — a ticket's sessions in the state-grouped roster.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus, TicketRef } from '../../../contract/common';
import { refUid } from '../../lib/ticket-uid';
import { placeOrchestratorChildren } from './orchestrator-placement';
import { flattenStateGroups, groupSessionsByState } from './state-groups';
import { placeTicketSessions, ticketLeads } from './ticket-placement';

function session(id: string, over: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id,
    name: id,
    cwd: '/repo',
    model: { id: 'm', label: 'M' },
    status: 'idle',
    contextUsedTokens: 0,
    contextLimitTokens: 0,
    startedAt: 0,
    lastActivityAt: 0,
    permissionMode: 'default',
    runtime: 'native',
    accountId: 'default',
    agentRuntime: 'claude-code',
    protocol: 'anthropic',
    ...over,
  } as SessionMeta;
}

const ORB: TicketRef = { id: '10042', key: 'ORB-412', url: 'u', summary: 'OAuth state lost', type: 'Bug', site: 'acme.atlassian.net' };
const ORB2: TicketRef = { id: '10050', key: 'ORB-398', url: 'u', summary: 'Honour retry', type: 'Story', site: 'acme.atlassian.net' };
const on = (id: string, ticket: TicketRef, status: SessionStatus, startedAt: number) => session(id, { ticket, status, startedAt });

function place(sessions: SessionMeta[]) {
  const nodes = groupSessionsByState(sessions);
  return placeTicketSessions(nodes, sessions);
}

describe('ticketLeads', () => {
  it('picks the oldest live session, else the oldest', () => {
    const leads = ticketLeads([
      on('old-done', ORB, 'done', 1),
      on('young', ORB, 'running', 5),
      on('older', ORB, 'idle', 3),
      on('only-done', ORB2, 'done', 9),
    ]);
    expect(leads.get(refUid(ORB))).toBe('older');
    expect(leads.get(refUid(ORB2))).toBe('only-done');
  });
});

describe('placeTicketSessions', () => {
  it('never nests two tickets with the same id and key of two sites (jira-multi-account FR-19)', () => {
    const B: TicketRef = { ...ORB, site: 'client-b.atlassian.net' };
    const old: TicketRef = { ...ORB, site: undefined };
    const sessions = [
      on('a', ORB, 'running', 1),
      on('b', B, 'running', 2),
      on('siteless', old, 'running', 3),
      on('b2', B, 'running', 4),
      on('a2', ORB, 'running', 5),
    ];
    expect(ticketLeads(sessions).size).toBe(3);
    const { nodes, placement } = place(sessions);
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['a', 'a2', 'b', 'b2', 'siteless']);
    expect([...placement.nested]).toEqual(['a2', 'b2']);
  });

  it('nests a second session on the same ticket right under the lead, in the same band', () => {
    const sessions = [
      on('lead', ORB, 'running', 1),
      session('other', { status: 'running', startedAt: 2 }),
      on('second', ORB, 'running', 3),
    ];
    const { nodes, placement } = place(sessions);
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['lead', 'second', 'other']);
    expect([...placement.nested]).toEqual(['second']);
  });

  it('keeps each band in its own order and a session in another band as its own row', () => {
    const sessions = [
      on('lead', ORB, 'running', 1),
      session('b', { status: 'idle', startedAt: 2 }),
      on('waiting', ORB, 'awaiting_approval', 3),
      on('idle-sibling', ORB, 'idle', 4),
    ];
    const { nodes, placement } = place(sessions);
    expect(nodes.map((n) => [n.state, n.sessions.map((s) => s.id)])).toEqual([
      ['attention', ['waiting']],
      ['running', ['lead']],
      ['idle', ['b', 'idle-sibling']],
    ]);
    expect(placement.nested.size).toBe(0);
  });

  it('a ticket whose session waits on you is in NEEDS YOU, keyed, not nested', () => {
    const sessions = [on('lead', ORB, 'running', 1), on('asks', ORB, 'awaiting_input', 2)];
    const { nodes, placement } = place(sessions);
    const attention = nodes.find((n) => n.state === 'attention')!;
    expect(attention.sessions.map((s) => [s.id, s.ticket?.key])).toEqual([['asks', 'ORB-412']]);
    expect(placement.nested.has('asks')).toBe(false);
  });

  it('orders several nested sessions oldest first, whatever the band order', () => {
    const sessions = [on('c', ORB, 'idle', 30), on('lead', ORB, 'idle', 10), on('b', ORB, 'idle', 20)];
    const { nodes } = place(sessions);
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['lead', 'b', 'c']);
  });

  it('two tickets nest independently', () => {
    const sessions = [on('a1', ORB, 'idle', 1), on('b1', ORB2, 'idle', 2), on('a2', ORB, 'idle', 3), on('b2', ORB2, 'idle', 4)];
    const { nodes, placement } = place(sessions);
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect([...placement.nested].sort()).toEqual(['a2', 'b2']);
  });

  it('returns the same nodes when nothing moves (no ticket, or one session per ticket)', () => {
    const plain = [session('x'), session('y', { status: 'running' })];
    const nodes = groupSessionsByState(plain);
    expect(placeTicketSessions(nodes, plain).nodes).toBe(nodes);
    const single = [on('a', ORB, 'idle', 1), session('z')];
    const n2 = groupSessionsByState(single);
    expect(placeTicketSessions(n2, single).nodes).toBe(n2);
  });

  it('never pulls a child out of its conductor’s tree', () => {
    const sessions = [
      on('lead', ORB, 'running', 1),
      session('orch', { status: 'running', startedAt: 2, orchestrator: { scope: ['p1'] } }),
      session('child', { status: 'running', startedAt: 3, parentId: 'orch', ticket: ORB }),
    ];
    const orch = placeOrchestratorChildren(groupSessionsByState(sessions), sessions, {});
    const { nodes, placement } = placeTicketSessions(orch.nodes, sessions);
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['lead', 'orch']);
    expect(placement.nested.has('child')).toBe(false);
  });

  it('judges the lead against the unfiltered list: a filtered-out lead nests nobody', () => {
    const all = [on('lead', ORB, 'idle', 1), on('second', ORB, 'idle', 2)];
    const nodes = groupSessionsByState([all[1]]);
    const { placement } = placeTicketSessions(nodes, all);
    expect(placement.nested.size).toBe(0);
  });
});
