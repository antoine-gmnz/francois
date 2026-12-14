import { describe, expect, it } from 'vitest';
import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import type { CohorteRootState } from '../../lib/cohorteStore';
import { featureState, ticket } from './cohorte.testutil';
import { isWaitingOnYou, linkedFeature, rosterModel, sessionRoot } from './linkage';

const session = (over: Partial<SessionMeta> & { id: string }): SessionMeta => ({ cwd: '/wt/t42', ...over }) as SessionMeta;
const root = (...fs: ReturnType<typeof featureState>[]): CohorteRootState => ({
  tickets: fs.map((f) => ticket({ id: f.feature.ticketId, title: f.feature.title })),
  features: Object.fromEntries(fs.map((f) => [f.feature.id, f])),
  health: null,
  metrics: null,
  pollError: null, runs: [], provider: null,
  loaded: true,
});
const det: CohorteDetection = { state: 'detected', root: '/repo', supportedRange: '>=1.0.0 <2.0.0' };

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

// jira-cohorte-bridge FR-9b/FR-9c (FRAN-36): a host session carries the Jira ticket; its cohorte
// feature is the one whose ticket carries the key (the prefix link), not a cwd/branch match.
describe('linkedFeature through the Jira link (jira-cohorte-bridge FR-9b)', () => {
  const ref = { id: '10042', key: 'ORB-412', url: 'u', summary: 's', type: 'Bug' };
  const filed = featureState({ code: 'lead', word: 'lead' }, { id: 'orb-412-oauth-retry', ticketId: 'orb-412-oauth-retry', title: 'ORB-412 OAuth retry' });
  it('links a ticket session to the feature of its cohorte ticket', () => {
    const host = session({ id: 'h', cwd: '/repo', ticket: ref });
    expect(linkedFeature(host, root(filed), true)).toBe(filed);
    // Bridge off: cohorte-native-v4's linkage alone.
    expect(linkedFeature(host, root(filed))).toBeNull();
  });
  it('does not link on the prefix alone — the title must carry the key', () => {
    const renamed = featureState({}, { id: 'orb-412-x', ticketId: 'orb-412-x', title: 'Renamed' });
    expect(linkedFeature(session({ id: 'h', cwd: '/repo', ticket: ref }), root(renamed), true)).toBeNull();
    expect(linkedFeature(session({ id: 'h', cwd: '/repo', ticket: { ...ref, key: 'ORB-41' } }), root(filed), true)).toBeNull();
  });
  it('puts a waiting host under its ask, and marks a host whose feature is being driven', () => {
    const det2 = { '/repo': det };
    const host = session({ id: 'h', cwd: '/repo', ticket: ref });
    expect(rosterModel([host], det2, { '/repo': root(filed) }, () => true).bySession.get('h')?.ticket).toBe('orb-412-oauth-retry');
    const driving = featureState({ code: 'none' }, { id: 'orb-412-oauth-retry', ticketId: 'orb-412-oauth-retry', title: 'ORB-412 OAuth retry' }, {
      drive: { pid: 1, log: '/l', running: true, tail: [] },
    });
    const m = rosterModel([host], det2, { '/repo': root(driving) }, () => true);
    expect(m.bySession.has('h')).toBe(false);
    expect(m.driving.has('h')).toBe(true);
    expect(m.orphans).toEqual([]);
    expect(rosterModel([host], det2, { '/repo': root(driving) }).driving.size).toBe(0);
  });
  it('gives a host its cohorte second line (FR-9c, 68) — only a host linked through its key', () => {
    const det2 = { '/repo': det };
    const host = session({ id: 'h', cwd: '/repo', ticket: ref });
    const driving = featureState({ code: 'none' }, { id: 'orb-412-oauth-retry', ticketId: 'orb-412-oauth-retry', title: 'ORB-412 OAuth retry', stages: [{ stage: 'build', status: 'running', model: null, costUsd: null, startedAt: null, endedAt: null, note: null }] }, {
      drive: { pid: 1, log: '/l', running: true, tail: [] },
    });
    expect(rosterModel([host], det2, { '/repo': root(driving) }, () => true).hostLines.get('h')).toBe('cohorte · build · autopilot');
    expect(rosterModel([host], det2, { '/repo': root(driving) }).hostLines.size).toBe(0);
    const wt = featureState({ code: 'none' }, { worktree: '/wt/t42' });
    expect(rosterModel([session({ id: 's', cwd: '/wt/t42' })], { '/wt/t42': det }, { '/repo': root(wt) }, () => true).hostLines.size).toBe(0);
  });
  it('a worktree-linked session is never moved to RUNNING by the drive (not a host)', () => {
    const wt = featureState({ code: 'none' }, { worktree: '/wt/t42' }, { drive: { pid: 1, log: '/l', running: true, tail: [] } });
    const m = rosterModel([session({ id: 's', cwd: '/wt/t42' })], { '/wt/t42': det }, { '/repo': root(wt) }, () => true);
    expect(m.driving.size).toBe(0);
  });
});
