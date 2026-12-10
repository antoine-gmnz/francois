import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../contract/common';
import { filterSessionsInProject, sessionInProject } from './session-scope';

const s = (over: Partial<SessionMeta>): SessionMeta => ({ id: 'x', ...over }) as SessionMeta;

describe('sessionInProject (orchestrator FR-28)', () => {
  it('matches a session by its own projectId', () => {
    expect(sessionInProject(s({ projectId: 'a' }), 'a')).toBe(true);
    expect(sessionInProject(s({ projectId: 'a' }), 'b')).toBe(false);
  });
  it('lists an orchestrator under every project in its marker scope, and no other', () => {
    const orch = s({ orchestrator: { scope: ['a', 'b'] } });
    expect(sessionInProject(orch, 'a')).toBe(true);
    expect(sessionInProject(orch, 'b')).toBe(true);
    expect(sessionInProject(orch, 'c')).toBe(false);
  });
  it('a session without projectId or marker is in no project', () => {
    expect(sessionInProject(s({}), 'a')).toBe(false);
  });
});

describe('filterSessionsInProject', () => {
  const orch = s({ id: 'o', orchestrator: { scope: ['a'] } });
  const child = s({ id: 'c', projectId: 'b' });
  const mine = s({ id: 'm', projectId: 'a' });
  const all = [orch, child, mine];
  it('null = All projects keeps everything', () => {
    expect(filterSessionsInProject(all, null)).toBe(all);
  });
  it('filters by project incl. scoped orchestrators; children by their own projectId', () => {
    expect(filterSessionsInProject(all, 'a').map((x) => x.id)).toEqual(['o', 'm']);
    expect(filterSessionsInProject(all, 'b').map((x) => x.id)).toEqual(['c']);
  });
});
