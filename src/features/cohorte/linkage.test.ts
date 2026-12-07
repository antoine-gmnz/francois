import { describe, expect, it } from 'vitest';
import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import type { CohorteRootState } from '../../lib/cohorteStore';
import { featureState } from './cohorte.testutil';
import { isWaitingOnYou, linkedFeature, rosterModel, sessionRoot } from './linkage';

const session = (over: Partial<SessionMeta> & { id: string }): SessionMeta => ({ cwd: '/wt/t42', ...over }) as SessionMeta;
const root = (...fs: ReturnType<typeof featureState>[]): CohorteRootState => ({
  tickets: [],
  features: Object.fromEntries(fs.map((f) => [f.feature.id, f])),
  health: null,
  metrics: null,
  pollError: null,
  loaded: true,
});
const det: CohorteDetection = { state: 'detected', root: '/repo', supportedRange: '>=4.2.0 <5.0.0' };

describe('isWaitingOnYou', () => {
  it('is true for the codes that need a person and false for elsewhere/none', () => {
    for (const c of ['lead', 'checkpoint', 'question', 'person', 'error'] as const) expect(isWaitingOnYou(c)).toBe(true);
    expect(isWaitingOnYou('elsewhere')).toBe(false);
    expect(isWaitingOnYou('none')).toBe(false);
  });
});

describe('linkedFeature (FR-21)', () => {
  const f = featureState({ code: 'question' }, { worktree: '/wt/t42', branch: 'feat/t42' });
  it('links by worktree path, ignoring separator style', () => {
    expect(linkedFeature(session({ id: 's', cwd: '/wt/t42' }), root(f))).toBe(f);
    expect(linkedFeature(session({ id: 's', cwd: '\\wt\\t42' }), root(f))).toBe(f);
  });
  it('links by branch', () => {
    const s = session({ id: 's', cwd: '/elsewhere', worktree: { branch: 'feat/t42', path: '/x', baseRef: 'main', sourceRepoRoot: '/r' } as SessionMeta['worktree'] });
    expect(linkedFeature(s, root(f))).toBe(f);
  });
  it('otherwise links to the project only', () => {
    expect(linkedFeature(session({ id: 's', cwd: '/nope' }), root(f))).toBeNull();
    expect(linkedFeature(session({ id: 's' }), undefined)).toBeNull();
  });
});

describe('rosterModel (FR-35)', () => {
  const waiting = featureState({ code: 'question', word: 'question' }, { worktree: '/wt/t42' });
  const other = featureState({ code: 'checkpoint', word: 'cp1' }, { id: 'T-43', ticketId: 'T-43', worktree: '/wt/t43' });

  it('sessionRoot reads the detection of the cwd', () => {
    expect(sessionRoot({ cwd: '/wt/t42' }, { '/wt/t42': det })).toBe('/repo');
    expect(sessionRoot({ cwd: '/wt/t42' }, { '/wt/t42': { ...det, state: 'cli-missing' } })).toBeNull();
  });

  it('puts a linked session under its ask and the rest as project-level rows', () => {
    const m = rosterModel([session({ id: 's1' })], { '/wt/t42': det }, { '/repo': root(waiting, other) });
    expect(m.bySession.get('s1')).toEqual({ root: '/repo', ticket: 'T-42', line: 'T-42 · CP2 question' });
    expect(m.orphans.map((o) => o.ticket)).toEqual(['T-43']);
  });

  it('shows nothing for a feature that is not waiting on you', () => {
    const m = rosterModel([], {}, { '/repo': root(featureState({ code: 'elsewhere' })) });
    expect(m.orphans).toEqual([]);
  });
});
