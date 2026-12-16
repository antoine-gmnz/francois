// jira-epic-cohorte FR-45 — an epic's hosts in the roster: once in their orchestrator's tree, the tree
// winning over the ticket's group, and also in NEEDS YOU, led by the key, while cohorte waits on you.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import { epicFleet, rootsOf, ticketStep } from '../../lib/fleet-ticket.testutil';
import { featureState } from '../cohorte/cohorte.testutil';
import { hostOrchestrators, placeOrchestratorChildren } from './orchestrator-placement';
import { flattenStateGroups, groupSessionsByState } from './state-groups';
import { placeTicketSessions } from './ticket-placement';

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

const orch = session('o1', { status: 'running', name: 'oauth-retries', orchestrator: { scope: ['p'] } });
const ticket = (key: string) => ({ key, id: key, site: 'acme.atlassian.net', url: '', summary: '', type: 'Story' });
// An adopted host: cohorte took it by hand, so it has no parentId (FR-17, FR-21).
const host = (id: string, key: string, status: SessionStatus = 'running', parentId?: string) => session(id, { status, ticket: ticket(key), parentId });

const fleets = { o1: { ...epicFleet([ticketStep(1, 'done'), ticketStep(2, 'active', { key: 'ORB-398', name: 'max-attempts', sessionId: 'h2' }), ticketStep(3, 'active', { sessionId: 'h3' })]), orchestratorId: 'o1' } };

function place(all: SessionMeta[], forced?: ReadonlySet<string>, roots = rootsOf()) {
  return placeOrchestratorChildren(groupSessionsByState(all, undefined, forced), all, fleets, roots);
}

describe('an epic in the roster (FR-45)', () => {
  it('knows whose host a session is from the fleet, parentId or not', () => {
    expect([...hostOrchestrators(fleets)]).toEqual([
      ['h2', 'o1'],
      ['h3', 'o1'],
    ]);
  });

  it('puts an adopted host in the tree once, and nowhere else', () => {
    const all = [orch, host('h2', 'ORB-398'), host('h3', 'ORB-403', 'running', 'o1')];
    const placed = place(all);
    const painted = flattenStateGroups(placed.nodes).map((s) => s.id);
    expect(painted).toEqual(['o1']);
    const tree = placed.placement.trees.get('o1') ?? [];
    expect(tree.filter((l) => l.child?.id === 'h2')).toHaveLength(1);
    expect(tree.map((l) => l.name)).toEqual(['ORB-401 · step-1', 'ORB-398 · max-attempts', 'ORB-403 · step-3']);
  });

  it('the tree wins over the ticket group: another session of the ticket does not take the host', () => {
    const other = host('x', 'ORB-398', 'running');
    const all = [orch, host('h2', 'ORB-398'), other];
    const placed = place(all);
    const tickets = placeTicketSessions(placed.nodes, all);
    expect(flattenStateGroups(tickets.nodes).map((s) => s.id).sort()).toEqual(['o1', 'x']);
    expect(tickets.placement.nested.has('h2')).toBe(false);
  });

  it('a host cohorte waits on is also in NEEDS YOU, via its orchestrator and step', () => {
    const all = [orch, host('h2', 'ORB-398')];
    const waiting = featureState({ code: 'checkpoint', word: 'cp1' }, { id: 'orb-398-x', ticketId: 'orb-398-x' });
    const placed = place(all, new Set(['h2']), rootsOf(waiting));
    expect(placed.nodes.map((n) => [n.state, n.sessions.map((s) => s.id)])).toEqual([
      ['attention', ['h2']],
      ['running', ['o1']],
    ]);
    expect(placed.placement.via.get('h2')).toBe('via oauth-retries · step 2');
    expect(placed.placement.trees.get('o1')?.find((l) => l.child?.id === 'h2')).toMatchObject({ kind: 'needsYou' });
  });
});
