import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import { nestSessions, nestStateNodes, rosterNesting, subSessionsLabel } from './roster-nesting';
import { flattenStateGroups, groupSessionsByState } from './state-groups';

function s(id: string, status: SessionMeta['status'] = 'running', parentSessionId?: string): SessionMeta {
  return {
    id,
    name: `n-${id}`,
    cwd: '/r',
    model: { id: 'm', label: 'M' },
    status,
    contextUsedTokens: 0,
    contextLimitTokens: 0,
    startedAt: 0,
    lastActivityAt: 0,
    permissionMode: 'default',
    permissionModeSince: 0,
    runtime: 'native',
    accountId: 'default',
    agentRuntime: 'claude-code',
    protocol: 'anthropic',
    responseMode: 'default',
    allowGit: false,
    ...(parentSessionId ? { parentSessionId } : {}),
  };
}

const ids = (list: readonly SessionMeta[]) => list.map((x) => x.id);

describe('nestSessions (cli-companion FR-38)', () => {
  it('moves same-list children right after their parent, keeping their order', () => {
    expect(ids(nestSessions([s('c1', 'running', 'p'), s('x'), s('p'), s('c2', 'running', 'p')]))).toEqual(['x', 'p', 'c1', 'c2']);
  });

  it('leaves a list with no parent in it untouched', () => {
    const list = [s('a'), s('b', 'running', 'gone')];
    expect(ids(nestSessions(list))).toEqual(['a', 'b']);
  });

  it('keeps a parent cycle rather than dropping it', () => {
    expect(ids(nestSessions([s('a', 'running', 'b'), s('b', 'running', 'a')])).sort()).toEqual(['a', 'b']);
  });
});

describe('rosterNesting (cli-companion FR-38–40)', () => {
  it('indents same-band children, names a parent in another band, counts children', () => {
    const all = [s('p', 'running'), s('c1', 'running', 'p'), s('c2', 'awaiting_approval', 'p')];
    const nodes = nestStateNodes(groupSessionsByState(all));
    const info = rosterNesting(nodes, all);
    expect(info.get('c1')).toEqual({ nested: true, parentName: null, childCount: 0 });
    expect(info.get('c2')).toEqual({ nested: false, parentName: 'n-p', childCount: 0 });
    expect(info.get('p')?.childCount).toBe(2);
    // the cursor walks the painted, nested order
    expect(ids(flattenStateGroups(nodes))).toEqual(['c2', 'p', 'c1']);
  });

  it('labels the sub-session count', () => {
    expect(subSessionsLabel(0)).toBe('');
    expect(subSessionsLabel(1)).toBe('· 1 sub-session');
    expect(subSessionsLabel(3)).toBe('· 3 sub-sessions');
  });
});
