import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import { SESSION_STATUSES, STATUS_COLOR } from '../../../contract/fleet-board';
import {
  COLLAPSED_STATES_KEY,
  DEFAULT_COLLAPSED_STATES,
  flattenStateGroups,
  orphanRowId,
  rosterCursorRows,
  groupSessionsByState,
  parseCollapsedStates,
  persistCollapsedStates,
  STATE_ORDER,
  STATE_STATUS,
  stateGroupKey,
  stateOf,
  type SessionState,
} from './state-groups';

function session(over: Partial<SessionMeta> & { id: string }): SessionMeta {
  return {
    name: over.id,
    cwd: '/tmp/repo',
    model: { id: 'claude-sonnet-5', label: 'Sonnet 5' },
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

describe('stateOf', () => {
  it('routes every SessionStatus to a bucket', () => {
    for (const status of SESSION_STATUSES) {
      expect(STATE_ORDER).toContain(stateOf(status));
    }
  });

  it('puts both parked states AND error in the attention bucket', () => {
    expect(stateOf('awaiting_approval')).toBe('attention');
    expect(stateOf('awaiting_input')).toBe('attention');
    expect(stateOf('error')).toBe('attention');
  });

  it('treats starting as running, and done as archived', () => {
    expect(stateOf('starting')).toBe('running');
    expect(stateOf('running')).toBe('running');
    expect(stateOf('idle')).toBe('idle');
    expect(stateOf('done')).toBe('archived');
  });
});

describe('STATE_STATUS', () => {
  it('names a status the contract has a colour for, for every state', () => {
    for (const state of STATE_ORDER) {
      const status: SessionStatus = STATE_STATUS[state];
      expect(STATUS_COLOR[status]).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('maps each state onto a status that falls back into it', () => {
    for (const state of STATE_ORDER) {
      expect(stateOf(STATE_STATUS[state])).toBe(state);
    }
  });
});

describe('groupSessionsByState', () => {
  it('emits groups in STATE_ORDER whatever the session order', () => {
    const nodes = groupSessionsByState([
      session({ id: 'a', status: 'idle' }),
      session({ id: 'b', status: 'awaiting_approval' }),
      session({ id: 'c', status: 'running' }),
      session({ id: 'd', status: 'done' }),
    ]);
    expect(nodes.map((n) => n.state)).toEqual(['attention', 'running', 'idle', 'archived']);
  });

  it('drops empty groups entirely', () => {
    const nodes = groupSessionsByState([session({ id: 'a', status: 'idle' })]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].key).toBe(stateGroupKey('idle'));
  });

  it('keeps incoming order inside a bucket', () => {
    const nodes = groupSessionsByState([
      session({ id: 'a', status: 'idle' }),
      session({ id: 'b', status: 'running' }),
      session({ id: 'c', status: 'idle' }),
    ]);
    const idle = nodes.find((n) => n.state === 'idle')!;
    expect(idle.sessions.map((s) => s.id)).toEqual(['a', 'c']);
  });

  it('returns nothing for an empty fleet', () => {
    expect(groupSessionsByState([])).toEqual([]);
  });
});

describe('flattenStateGroups', () => {
  const nodes = groupSessionsByState([
    session({ id: 'blocked', status: 'awaiting_input' }),
    session({ id: 'live', status: 'running' }),
    session({ id: 'old', status: 'done' }),
  ]);

  it('walks the painted order', () => {
    expect(flattenStateGroups(nodes).map((s) => s.id)).toEqual(['blocked', 'live', 'old']);
  });

  it('skips a collapsed group so its rows cannot take the cursor', () => {
    const collapsed = new Set([stateGroupKey('archived')]);
    expect(flattenStateGroups(nodes, collapsed).map((s) => s.id)).toEqual(['blocked', 'live']);
  });

  it('walks node.tiers when present (roster-group-tier FR-21), skipping a collapsed tier', () => {
    const withTiers: typeof nodes = nodes.map((node) =>
      node.state === 'running'
        ? {
            ...node,
            tiers: [
              { key: 'gtier:state:running:group:a', groupKey: 'group:a', label: 'A', sessions: node.sessions },
            ],
          }
        : node,
    );
    expect(flattenStateGroups(withTiers).map((s) => s.id)).toEqual(['blocked', 'live', 'old']);
    expect(
      flattenStateGroups(withTiers, new Set(), new Set(['gtier:state:running:group:a'])).map((s) => s.id),
    ).toEqual(['blocked', 'old']);
  });

  it('falls back to node.sessions when tiers is absent or null', () => {
    const withNullTiers: typeof nodes = nodes.map((node) => ({ ...node, tiers: null }));
    expect(flattenStateGroups(withNullTiers).map((s) => s.id)).toEqual(['blocked', 'live', 'old']);
  });
});

describe('parseCollapsedStates', () => {
  it('defaults ARCHIVED collapsed when nothing has been persisted', () => {
    expect([...parseCollapsedStates(null)]).toEqual([...DEFAULT_COLLAPSED_STATES]);
  });

  it('takes a persisted record verbatim, including an empty one', () => {
    expect([...parseCollapsedStates('[]')]).toEqual([]);
    expect([...parseCollapsedStates('["state:idle"]')]).toEqual(['state:idle']);
  });

  it('degrades malformed input to the default', () => {
    expect([...parseCollapsedStates('not json')]).toEqual([...DEFAULT_COLLAPSED_STATES]);
    expect([...parseCollapsedStates('{"a":1}')]).toEqual([...DEFAULT_COLLAPSED_STATES]);
  });

  it('drops non-string members', () => {
    expect([...parseCollapsedStates('["state:idle",7,null]')]).toEqual(['state:idle']);
  });

  it('reads back what persistCollapsedStates would have written', () => {
    const keys: SessionState[] = ['idle', 'archived'];
    const written = JSON.stringify([...new Set(keys.map(stateGroupKey))]);
    expect([...parseCollapsedStates(written)]).toEqual(['state:idle', 'state:archived']);
  });

  it('persistCollapsedStates never throws without a localStorage', () => {
    expect(() => persistCollapsedStates(new Set(['state:idle']))).not.toThrow();
    expect(COLLAPSED_STATES_KEY).toBe('francois.collapsedStateGroups');
  });
});

describe('groupSessionsByState — finished, unseen turns', () => {
  it('floats unseen rows to the top of IDLE, keeping order within each half', () => {
    const nodes = groupSessionsByState(
      [
        session({ id: 'a', status: 'idle' }),
        session({ id: 'b', status: 'idle' }),
        session({ id: 'c', status: 'idle' }),
        session({ id: 'd', status: 'idle' }),
      ],
      { c: true, d: true },
    );
    expect(nodes[0].sessions.map((s) => s.id)).toEqual(['c', 'd', 'a', 'b']);
  });

  it('leaves the order alone when nothing is unseen', () => {
    const nodes = groupSessionsByState([session({ id: 'a', status: 'idle' }), session({ id: 'b', status: 'idle' })], {});
    expect(nodes[0].sessions.map((s) => s.id)).toEqual(['a', 'b']);
  });
});

describe('groupSessionsByState · forceAttention (cohorte-native-v4 FR-35)', () => {
  it('moves a linked session under WAITING ON YOU whatever its own status', () => {
    const nodes = groupSessionsByState(
      [session({ id: 'a', status: 'idle' }), session({ id: 'b', status: 'running' }), session({ id: 'c', status: 'idle' })],
      undefined,
      new Set(['a']),
    );
    expect(nodes.map((n) => [n.state, n.sessions.map((s) => s.id)])).toEqual([
      ['attention', ['a']],
      ['running', ['b']],
      ['idle', ['c']],
    ]);
  });

  it('is a no-op without the set', () => {
    expect(groupSessionsByState([session({ id: 'a', status: 'idle' })]).map((n) => n.state)).toEqual(['idle']);
  });
});

describe('groupSessionsByState · forceRunning (jira-cohorte-bridge FR-9c)', () => {
  it("puts an idle host under RUNNING while cohorte drives its feature, but its own waiting state wins", () => {
    const nodes = groupSessionsByState(
      [session({ id: 'h', status: 'idle' }), session({ id: 'w', status: 'awaiting_input' }), session({ id: 'x', status: 'archived' as never })],
      undefined,
      undefined,
      new Set(['h', 'w', 'x']),
    );
    const at = (id: string) => nodes.find((n) => n.sessions.some((s) => s.id === id))?.state;
    expect(at('h')).toBe('running');
    expect(at('w')).toBe('attention');
  });
});

describe('rosterCursorRows · Cohorte orphan rows (cohorte-native-v4 FR-35)', () => {
  const orphans = [
    { root: '/repo/orbit', ticket: 'T-1' },
    { root: '/repo/orbit', ticket: 'T-2' },
  ];

  it('puts the orphan rows first, ahead of WAITING ON YOU — their painted place', () => {
    const nodes = groupSessionsByState([session({ id: 'a', status: 'awaiting_input' }), session({ id: 'b', status: 'idle' })]);
    const rows = rosterCursorRows(nodes, new Set(), undefined, orphans);
    expect(rows.map((r) => r.id)).toEqual([orphanRowId(orphans[0]), orphanRowId(orphans[1]), 'a', 'b']);
    expect(rows[0].orphan).toEqual(orphans[0]);
    expect(rows[2].orphan).toBeNull();
  });

  it('keeps them when no session waits (they get a heading of their own)', () => {
    const nodes = groupSessionsByState([session({ id: 'b', status: 'idle' })]);
    expect(rosterCursorRows(nodes, new Set([stateGroupKey('attention')]), undefined, orphans).map((r) => r.id)).toEqual([
      orphanRowId(orphans[0]),
      orphanRowId(orphans[1]),
      'b',
    ]);
  });

  it('drops them with a collapsed WAITING ON YOU, since they are not painted', () => {
    const nodes = groupSessionsByState([session({ id: 'a', status: 'awaiting_input' }), session({ id: 'b', status: 'idle' })]);
    expect(rosterCursorRows(nodes, new Set([stateGroupKey('attention')]), undefined, orphans).map((r) => r.id)).toEqual(['b']);
  });

  it('gives orphan rows ids no session id can take', () => {
    expect(orphanRowId(orphans[0])).not.toMatch(/^[0-9a-f-]{36}$/);
    expect(orphanRowId(orphans[0])).not.toBe(orphanRowId(orphans[1]));
  });
});

describe('rosterCursorRows · a conductor and its tree (FRAN-70)', () => {
  const line = (key: string, child: SessionMeta | null) => ({
    id: `step:o:${key}`,
    name: key,
    number: 1,
    kind: 'active' as const,
    ask: null,
    child,
    after: [],
  });
  const waiting = session({ id: 'c1', status: 'awaiting_approval' });
  const nodes = groupSessionsByState([waiting, session({ id: 'o', status: 'running' }), session({ id: 'z', status: 'running' })]);
  const trees = new Map([['o', [line('1', waiting), line('2', null), line('3', session({ id: 'c3', status: 'running' }))]]]);
  const rows = rosterCursorRows(nodes, new Set(), undefined, [], trees);

  it('walks the started steps right after their conductor, and skips a queued one', () => {
    expect(rows.map((r) => r.id)).toEqual(['c1', 'o', 'step:o:1', 'step:o:3', 'z']);
  });

  it('a waiting child is two stops with two ids, both opening it', () => {
    expect(rows.filter((r) => r.session?.id === 'c1').map((r) => r.id)).toEqual(['c1', 'step:o:1']);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });
});
