// FRAN-79 (CL-4): the feature view's phase line, ticket card and Run box, as pure data.
import { describe, expect, it } from 'vitest';
import { feature, featureState, ticket } from './cohorte.testutil';
import { phaseLine, phaseSegments, runFacts, ticketCard } from './feature-layout';

const NOW = Date.parse('2026-12-03T12:00:00Z');

describe('phaseLine', () => {
  it('names the phase, its step out of twelve, and what is going on', () => {
    expect(phaseLine(featureState({}, { phase: 'autopilot' }, { drive: { pid: 1, log: '', running: true, tail: [] } }), NOW)).toEqual({ phase: 'Autopilot', step: 5, total: 12, doing: 'autopilot is running' });
    expect(phaseLine(featureState({}, { phase: 'merging' }), NOW)).toMatchObject({ phase: 'Merging', step: 10, doing: 'nothing running' });
  });

  it('says the lead is waiting on you while the lead asks', () => {
    expect(phaseLine(featureState({ code: 'lead', word: 'framing' }, { phase: 'framing' }), NOW)).toMatchObject({ phase: 'Framing', step: 2, doing: 'the lead is waiting on you' });
  });

  it('names an open checkpoint by its number', () => {
    const s = featureState({ code: 'checkpoint', word: 'cp2' }, { phase: 'cp2', checkpoint: { kind: 'cp2', reason: 'why', openedAt: 'x' } });
    expect(phaseLine(s, NOW)).toMatchObject({ phase: 'Checkpoint 2', step: 6, doing: 'waiting on you' });
  });

  it('has no step count once failed, abandoned or in an unknown phase', () => {
    expect(phaseLine(featureState({}, { phase: 'failed', error: 'boom' }), NOW)).toMatchObject({ phase: 'Failed', step: null });
    expect(phaseLine(featureState({}, { phase: 'abandoned' }), NOW)).toMatchObject({ step: null });
    expect(phaseLine(featureState({}, { phase: 'teleporting' }), NOW)).toMatchObject({ phase: 'Teleporting', step: null });
  });
});

describe('ticketCard', () => {
  it('shows tags without an unknown size, the need, the first three criteria and how many more', () => {
    const c = ticketCard(ticket({ size: '?', need: 'Patients forget.', criteria: ['a', 'b', 'c', 'd', 'e'] }), NOW);
    expect(c.tags).toEqual(['feature', 'medium']);
    expect(c.need).toBe('Patients forget.');
    expect(c.criteria).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(c.shown).toEqual(['a', 'b', 'c']);
    expect(c.more).toBe(2);
    expect(c.requester).toBe('ana');
    expect(c.updated).not.toBe('');
  });

  it('has no need and no criteria section when the ticket carries none, and no requester when empty', () => {
    const c = ticketCard(ticket({ need: '  ', criteria: [], requester: '' }), NOW);
    expect(c.need).toBeNull();
    expect(c.shown).toEqual([]);
    expect(c.more).toBe(0);
    expect(c.requester).toBeNull();
    expect(c.tags).toEqual(['feature', 'medium', 'M']);
  });

  it('shows exactly three criteria with nothing more', () => {
    expect(ticketCard(ticket({ criteria: ['a', 'b', 'c'] }), NOW).more).toBe(0);
  });
});

describe('runFacts', () => {
  it('lists branch, worktree, PR, rounds and cost, with — for what is missing', () => {
    expect(runFacts(feature({ branch: 'feat/x', worktree: '/wt/x', pr: null, rounds: 2, costUsd: 4.12 }))).toEqual([
      { label: 'Branch', value: 'feat/x' },
      { label: 'Worktree', value: '/wt/x' },
      { label: 'PR', value: '—', url: null },
      { label: 'Rounds', value: '2' },
      { label: 'Cost', value: '$4.12' },
    ]);
    expect(runFacts(feature({ pr: 'https://github.com/o/r/pull/7' }))[2]).toMatchObject({ value: 'https://github.com/o/r/pull/7', url: 'https://github.com/o/r/pull/7' });
    expect(runFacts(feature())[0].value).toBe('—');
  });
});

describe('phaseSegments', () => {
  const states = (over: Parameters<typeof feature>[0]) => phaseSegments(feature(over)).map((s) => s.state);

  it('marks the phases before the current one done and the current one live', () => {
    expect(states({ phase: 'autopilot' })).toEqual([...Array(4).fill('done'), 'live', ...Array(7).fill('todo')]);
    expect(states({ phase: 'done' })).toEqual(Array(12).fill('done'));
    expect(phaseSegments(feature({ phase: 'pr' }))[8]).toEqual({ id: 'pr', state: 'live' });
  });

  it('shows where a failed or abandoned feature stopped', () => {
    const failed = states({ phase: 'failed', stages: [{ stage: 'review', runId: 'r', model: null, status: 'failed', costUsd: null, startedAt: null, endedAt: null, note: null }] });
    expect(failed).toEqual([...Array(6).fill('done'), 'failed', ...Array(5).fill('todo')]);
    expect(states({ phase: 'abandoned' })).toEqual(['abandoned', ...Array(11).fill('todo')]);
  });

  it('places every phase cohorte 1.x names on the bar, checkpoints and shipping included', () => {
    const order = ['provisioning', 'framing', 'cp1', 'freezing', 'autopilot', 'cp2', 'cp3', 'shipping', 'pr', 'merging', 'closing'];
    expect(order.map((phase) => states({ phase }).indexOf('live'))).toEqual(order.map((_, i) => i));
    const s = featureState({ code: 'checkpoint', word: 'cp1' }, { phase: 'cp1', checkpoint: { kind: 'cp1', reason: null, openedAt: 'x' } });
    expect(phaseLine(s, NOW)).toMatchObject({ phase: 'Checkpoint 1', step: 3 });
  });

  it('leaves an unknown phase all todo', () => {
    expect(states({ phase: 'teleporting' })).toEqual(Array(12).fill('todo'));
  });
});
