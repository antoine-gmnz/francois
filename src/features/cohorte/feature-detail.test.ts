import { describe, expect, it } from 'vitest';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { decisionRows, duration, headline, stageRows, track } from './feature-detail';

const T = Date.parse('2026-12-07T17:00:00Z');

function st(phase: string, over: Partial<CohorteFeatureState> = {}, feat: Partial<CohorteFeatureState['feature']> = {}): CohorteFeatureState {
  return {
    feature: { id: 'x', ticketId: 'x', title: 'X', phase, checkpoint: null, worktree: null, branch: null, pr: null, rounds: 0, costUsd: 0, error: null, warning: null, updatedAt: '', ...feat },
    waiting: { code: 'none', word: phase, reason: null },
    drive: null,
    accountId: null,
    polledAt: T,
    ...over,
  };
}

describe('track', () => {
  it('groups the phases into five steps, each label tied to its own segment', () => {
    const t = track(st('autopilot').feature);
    expect(t.map((s) => s.label)).toEqual(['Frame', 'Build', 'Review', 'Ship', 'Close']);
    expect(t.map((s) => s.state)).toEqual(['done', 'live', 'todo', 'todo', 'todo']);
    expect(t[1].detail).toBe('autopilot');
  });

  it('places an open checkpoint on its own step, not on Review', () => {
    const t = track(st('cp1', {}, { checkpoint: { kind: 'cp1', reason: null, openedAt: '' } }).feature);
    expect(t.map((s) => s.state)).toEqual(['live', 'todo', 'todo', 'todo', 'todo']);
  });

  it('puts cp1, cp2, cp3 and shipping on a step even with no checkpoint object', () => {
    const live = (phase: string) => track(st(phase).feature).find((s) => s.state === 'live')?.label;
    expect(['cp1', 'cp2', 'cp3', 'shipping'].map(live)).toEqual(['Frame', 'Build', 'Review', 'Ship']);
  });

  it('completes every step at done and leaves an unknown phase all todo', () => {
    expect(track(st('done').feature).every((s) => s.state === 'done')).toBe(true);
    expect(track(st('mystery').feature).every((s) => s.state === 'todo')).toBe(true);
  });

  it('shows where an abandoned or failed feature stopped, from its last checkpoint decision', () => {
    const abandoned = track(st('abandoned', {}, { decisions: [{ stage: 'cp1', question: 'Abandon', chosen: 'abandon', by: 'human', rationale: null, at: '' }] }).feature);
    expect(abandoned.map((s) => s.state)).toEqual(['abandoned', 'todo', 'todo', 'todo', 'todo']);
    const failed = track(st('failed', {}, { decisions: [{ stage: 'cp2', question: 'q', chosen: 'continue', by: 'human', rationale: null, at: '' }] }).feature);
    expect(failed.map((s) => s.state)).toEqual(['done', 'failed', 'todo', 'todo', 'todo']);
    const failedInReview = track(st('failed', {}, { stages: [{ stage: 'review', model: null, status: 'failed', costUsd: null, startedAt: null, endedAt: null, note: null }] }).feature);
    expect(failedInReview.map((s) => s.state)).toEqual(['done', 'done', 'failed', 'todo', 'todo']);
  });
});

describe('headline', () => {
  it('says the lead is working while our drive runs, with how long', () => {
    const h = headline(st('framing', { drive: { pid: 1, log: '', running: true, tail: [], startedAt: '2026-12-07T16:58:00Z' } }), T);
    expect(h).toMatchObject({ tone: 'running', label: 'Lead is working', since: '2m' });
  });

  it('puts a question that waits on you before a drive that still runs', () => {
    const s = st('autopilot', { waiting: { code: 'question', word: 'question', reason: null }, drive: { pid: 1, log: '', running: true, tail: [] } });
    expect(headline(s, T)).toMatchObject({ tone: 'attention', label: 'Waiting on you' });
  });

  it('names what waits on you, and terminal states plainly', () => {
    expect(headline(st('framing', { waiting: { code: 'lead', word: 'lead', reason: null } }), T)).toMatchObject({ tone: 'attention', label: 'Waiting on you' });
    expect(headline(st('abandoned'), T)).toMatchObject({ tone: 'idle', label: 'Abandoned' });
    expect(headline(st('done'), T)).toMatchObject({ tone: 'success', label: 'Done' });
    expect(headline(st('failed', { waiting: { code: 'error', word: 'failed', reason: null } }), T)).toMatchObject({ tone: 'danger', label: 'Failed' });
    expect(headline(st('building', { waiting: { code: 'elsewhere', word: 'elsewhere', reason: null } }), T)).toMatchObject({ tone: 'idle', label: 'Driven elsewhere' });
    expect(headline(st('building'), T)).toMatchObject({ tone: 'idle', label: 'Nothing running' });
  });
});

describe('stageRows', () => {
  it('reads a stage left running on a finished feature as stopped, never live', () => {
    const f = st('abandoned', {}, { stages: [{ stage: 'learn', model: 'sonnet', status: 'running', costUsd: null, startedAt: '2026-12-07T16:54:48Z', endedAt: null, note: 'abandoned' }] }).feature;
    const [row] = stageRows(f, T);
    expect(row).toMatchObject({ name: 'learn', model: 'sonnet', state: 'stopped', cost: '—', note: 'abandoned' });
  });

  it('reads a run Cohorte stopped as stopped, not done (4.3 fixture: the `fix` stage)', () => {
    const run = (status: string) => ({ stage: 'fix', model: null, status, costUsd: null, startedAt: null, endedAt: null, note: null });
    expect(stageRows(st('cp2', {}, { stages: ['stopped', 'cancelled', 'done', 'failed'].map(run) }).feature, T).map((r) => r.state)).toEqual(['stopped', 'stopped', 'done', 'failed']);
  });

  it('times a finished stage from start to end and a live one up to now', () => {
    const f = st('building', {}, {
      stages: [
        { stage: 'build', model: null, status: 'done', costUsd: 0.42, startedAt: '2026-12-07T16:00:00Z', endedAt: '2026-12-07T16:03:05Z', note: null },
        { stage: 'review', model: null, status: 'running', costUsd: null, startedAt: '2026-12-07T16:59:30Z', endedAt: null, note: null },
      ],
    }).feature;
    const rows = stageRows(f, T);
    expect(rows[0]).toMatchObject({ state: 'done', duration: '3m 05s', cost: '$0.42' });
    expect(rows[1]).toMatchObject({ state: 'live', duration: '30s' });
  });
});

describe('decisionRows / duration', () => {
  it('says who decided what, in plain words', () => {
    const f = st('framing', {}, { decisions: [{ stage: 'cp1', question: 'CP1 · the plan', chosen: 'approve', by: 'remote', rationale: 'relayed', at: '2026-12-07T16:00:00Z' }] }).feature;
    expect(decisionRows(f)[0]).toMatchObject({ stage: 'CP1', question: 'CP1 · the plan', chosen: 'approve', by: 'relayed from a session' });
  });

  it('formats seconds, minutes and hours', () => {
    expect(duration(9_000)).toBe('9s');
    expect(duration(125_000)).toBe('2m 05s');
    expect(duration(3_780_000)).toBe('1h 03m');
  });
});
