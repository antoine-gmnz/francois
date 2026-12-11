import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { ProjectMeta } from '../../../contract/projects';
import { scopeControl } from './scope-control';

const p = (id: string, name: string) => ({ id, name }) as unknown as ProjectMeta;
const s = (projectId: string | undefined, status: SessionMeta['status'] = 'idle', over: Partial<SessionMeta> = {}) =>
  ({ id: `${projectId}-${status}`, projectId, status, ...over }) as unknown as SessionMeta;

describe('scopeControl', () => {
  const projects = [p('a', 'alpha'), p('b', 'beta'), p('c', 'gamma')];

  it('reads All projects with every session, and never a waiting marker', () => {
    expect(scopeControl(projects, [s('a'), s('b', 'awaiting_input'), s(undefined)], null)).toEqual({
      label: 'All projects',
      count: 3,
      waitingElsewhere: 0,
    });
  });

  it('names the active project and counts its sessions only', () => {
    expect(scopeControl(projects, [s('a'), s('a', 'running'), s('b')], 'a')).toEqual({ label: 'alpha', count: 2, waitingElsewhere: 0 });
  });

  it('counts the OTHER projects with a session waiting — projects, not sessions, and never itself', () => {
    const sessions = [s('a', 'awaiting_approval'), s('b', 'awaiting_approval'), s('b', 'awaiting_input'), s('c', 'running')];
    expect(scopeControl(projects, sessions, 'a').waitingElsewhere).toBe(1);
  });

  it('a pending plan counts for each other project in its scope', () => {
    const orch = s(undefined, 'idle', { id: 'o', orchestrator: { scope: ['a', 'b', 'c'] } });
    expect(scopeControl(projects, [orch], 'a', new Set(['o'])).waitingElsewhere).toBe(2);
    expect(scopeControl(projects, [orch], 'a').waitingElsewhere).toBe(0);
  });

  it('does not read All projects while the registry is still loading', () => {
    expect(scopeControl([], [s('a')], 'a').label).not.toBe('All projects');
  });
});
