// FRAN-87 — the steps a running fleet card shows: what is in flight, and the last two to finish.

import { describe, expect, it } from 'vitest';
import { liveStep, NO_STEPS, parkSteps, settleStep, startStep, stopSteps, type SessionSteps } from './session-steps';

const start = (steps: SessionSteps, blockId: string, tool = 'Read', summary = `${blockId}.ts`, now = 0) => startStep(steps, { blockId, tool, summary }, now);
const run = (tool: string, meta: string, over: { tone?: 'error' | 'hookRefusal'; ms?: number } = {}) =>
  settleStep(start(NO_STEPS, 'a', tool), { blockId: 'a', meta, tone: over.tone }, over.ms ?? 0).settled[0]?.result;

describe('the settled steps', () => {
  it('are never more than the last two, oldest first', () => {
    let steps = NO_STEPS;
    for (const id of ['a', 'b', 'c', 'd']) {
      steps = settleStep(start(steps, id), { blockId: id, meta: '3 lines' }, 0);
      expect(steps.settled.length).toBeLessThanOrEqual(2);
    }
    expect(steps.settled.map((s) => s.target)).toEqual(['c.ts', 'd.ts']);
    expect(steps.running).toEqual([]);
  });

  it('follow the order parallel calls finish in, and the live step is the last one started', () => {
    const both = start(start(NO_STEPS, 'a'), 'b');
    expect(liveStep(both)?.blockId).toBe('b');
    const one = settleStep(both, { blockId: 'b', meta: '1 lines' }, 0);
    expect(liveStep(one)?.blockId).toBe('a');
    expect(settleStep(one, { blockId: 'a', meta: '1 lines' }, 0).settled.map((s) => s.blockId)).toEqual(['b', 'a']);
  });

  it('ignore the end of a call whose start was never seen', () => {
    expect(settleStep(NO_STEPS, { blockId: 'x', meta: '3 lines' }, 0)).toBe(NO_STEPS);
  });

  it('leave out the dispatch of a subagent, whose result is prose', () => {
    const steps = start(NO_STEPS, 'a', 'Task', 'reviewer');
    expect(liveStep(steps)?.tool).toBe('Task');
    expect(settleStep(steps, { blockId: 'a', meta: 'I reviewed the diff' }, 0)).toEqual(NO_STEPS);
  });
});

describe('what a settled step says of its result', () => {
  it('is the lines read or the lines changed', () => {
    expect(run('Read', '176 lines')).toEqual([{ tone: 'plain', text: '176 lines' }]);
    expect(run('Edit', '+34 −19')).toEqual([
      { tone: 'add', text: '+34' },
      { tone: 'del', text: '−19' },
    ]);
  });

  it('is how long a command ran, from a second up', () => {
    expect(run('Bash', '12 lines', { ms: 9_400 })).toEqual([{ tone: 'plain', text: '0:09' }]);
    expect(run('Bash', 'done', { ms: 72_000 })).toEqual([{ tone: 'plain', text: '1:12' }]);
    expect(run('Bash', '12 lines', { ms: 300 })).toEqual([{ tone: 'plain', text: '12 lines' }]);
  });

  it('is nothing when the call only says it is done', () => {
    expect(run('Read', 'done')).toEqual([]);
    expect(run('Bash', 'done')).toEqual([]);
    expect(run('Read', '')).toEqual([]);
  });

  it('is the failure, in red, whatever the runtime and however long it ran', () => {
    expect(run('Bash', 'error', { tone: 'error', ms: 9_000 })).toEqual([{ tone: 'error', text: 'error' }]);
    expect(run('Bash', 'exit 1', { ms: 9_000 })).toEqual([{ tone: 'error', text: 'exit 1' }]);
    expect(run('Edit', 'failed')).toEqual([{ tone: 'error', text: 'failed' }]);
    expect(run('Read', '', { tone: 'error' })).toEqual([{ tone: 'error', text: 'failed' }]);
  });

  it('names a hook refusal, with its reason on hover', () => {
    expect(run('Bash', 'rm is forbidden', { tone: 'hookRefusal' })).toEqual([{ tone: 'error', text: 'refused by hook', title: 'rm is forbidden' }]);
  });

  it('says a command was interrupted rather than how long it ran', () => {
    expect(run('Bash', 'interrupted', { ms: 9_000 })).toEqual([{ tone: 'plain', text: 'interrupted' }]);
  });

  it('never counts the wait for an approval as time the command ran', () => {
    const parked = parkSteps(start(NO_STEPS, 'a', 'Bash', 'git push'));
    expect(settleStep(parked, { blockId: 'a', meta: 'done' }, 300_000).settled[0].result).toEqual([]);
  });
});

describe('the step in flight', () => {
  it('takes the summary of a repeated start, on one line, and keeps its clock', () => {
    const steps = start(start(NO_STEPS, 'a', 'Bash', '', 1_000), 'a', 'Bash', 'npm test \\\n  -- auth', 5_000);
    expect(steps.running).toEqual([{ blockId: 'a', tool: 'Bash', target: 'npm test \\ -- auth', at: 1_000 }]);
  });

  it('stops with the turn; what finished stays', () => {
    const steps = start(settleStep(start(NO_STEPS, 'a'), { blockId: 'a', meta: '3 lines' }, 0), 'b');
    expect(stopSteps(steps)).toEqual({ running: [], settled: steps.settled });
  });

  it('hands back the same steps when nothing changed', () => {
    const steps = settleStep(start(NO_STEPS, 'a'), { blockId: 'a', meta: '3 lines' }, 0);
    expect(stopSteps(steps)).toBe(steps);
    expect(parkSteps(steps)).toBe(steps);
    expect(start(steps, 'b', ' ')).toBe(steps);
  });
});
