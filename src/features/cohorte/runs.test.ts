import { describe, expect, it } from 'vitest';
import { featureState, runRow, ticket, ticketRun } from './cohorte.testutil';
import { epicChildren, epicStart, liveRunOf, openRuns, replaceRun, runActionFor, runButtons, runHeadline, runOfEpic, runRows, runTitle } from './runs';

const cp1 = { kind: 'cp1', ticket: 'a', reason: 'the plan is ready' };

describe('finding a run', () => {
  const live = ticketRun({ tickets: [runRow({ id: 'a' }), runRow({ id: 'b' })] });
  const ended = ticketRun({ key: 'x+y', epic: null, running: false, state: 'stopped', tickets: [runRow({ id: 'x' }), runRow({ id: 'y' })] });

  it('a ticket is held by a run only while its orchestrator is alive', () => {
    expect(liveRunOf([live, ended], 'b')).toBe(live);
    expect(liveRunOf([live, ended], 'x')).toBeNull();
    expect(liveRunOf([live], 'other')).toBeNull();
    // the run leaves a ticket that failed where it is: taking it again is the developer's
    expect(liveRunOf([ticketRun({ tickets: [runRow({ id: 'a', state: 'failed' })] })], 'a')).toBeNull();
    expect(liveRunOf([ticketRun({ tickets: [runRow({ id: 'a', state: 'ready' })] })], 'a')).not.toBeNull();
  });

  it('names a run by its epic, else by its tickets, and lists the ones not done', () => {
    expect(runTitle(live)).toBe('Billing');
    expect(runTitle(ended)).toBe('x, y');
    expect(runTitle({ ...ended, order: ['a', 'b', 'c', 'd'] })).toBe('4 tickets');
    expect(runOfEpic([ended, live], 'billing')).toBe(live);
    expect(openRuns([live, ended, ticketRun({ key: 'z', state: 'done', running: false })])).toEqual([live, ended]);
  });

  it('replaces the run a control answered with, and keeps the order', () => {
    const next = { ...ended, state: 'waiting' };
    expect(replaceRun([live, ended], next)).toEqual([live, next]);
    expect(replaceRun([live], next)).toEqual([next, live]);
  });
});

describe('runHeadline', () => {
  it('says what moves it, in plain words', () => {
    expect(runHeadline(ticketRun({ tickets: [runRow({ state: 'running', phase: 'autopilot' }), runRow({ id: 'b', state: 'done' })] }))).toEqual({ label: 'Running', detail: '1 of 2 merged', tone: 'running' });
    expect(runHeadline(ticketRun({ running: false, state: 'waiting', waiting: [cp1], tickets: [runRow({ state: 'you' })] }))).toMatchObject({ label: '1 waits on you', tone: 'attention' });
    expect(runHeadline(ticketRun({ running: false, state: 'stopped' }))).toMatchObject({ label: 'Stopped', tone: 'idle' });
    expect(runHeadline(ticketRun({ running: false, state: 'done', tickets: [runRow({ state: 'done' })] }))).toMatchObject({ label: 'Done', tone: 'success' });
    expect(runHeadline(ticketRun({ running: false, state: 'reticulating' }))).toMatchObject({ label: 'reticulating', tone: 'idle' });
  });

  it('a ready ticket with no orchestrator asks for a click, before anything else', () => {
    const r = ticketRun({ running: false, state: 'waiting', waiting: [cp1], tickets: [runRow({ state: 'you' }), runRow({ id: 'b', state: 'ready' }), runRow({ id: 'c', state: 'ready' })] });
    expect(runHeadline(r)).toMatchObject({ label: '2 tickets can start', tone: 'attention' });
    // the orchestrator is alive: it starts them itself
    expect(runHeadline({ ...r, running: true, state: 'running' })).toMatchObject({ label: 'Running' });
  });

  it('an autopilot still running after the orchestrator left is not "stopped"', () => {
    expect(runHeadline(ticketRun({ running: false, state: 'waiting', tickets: [runRow({ state: 'running' })] }))).toMatchObject({ label: 'Running', tone: 'running' });
  });
});

describe('runRows', () => {
  it('one line per ticket, in order, with what it waits for', () => {
    const r = ticketRun({
      tickets: [
        runRow({ id: 'a', state: 'you', phase: 'cp1' }),
        runRow({ id: 'b', state: 'running', phase: 'autopilot' }),
        runRow({ id: 'c', state: 'waiting', waitingOn: ['a', 'b'] }),
        runRow({ id: 'd', state: 'ready' }),
        runRow({ id: 'e', state: 'shipped', phase: 'pr', waitingOn: ['b'] }),
        runRow({ id: 'f', state: 'failed', error: 'take failed' }),
        runRow({ id: 'g', state: 'done' }),
        runRow({ id: 'h', state: 'paused-by-aliens' }),
      ],
      waiting: [cp1],
    });
    expect(runRows(r).map((x) => [x.id, x.line, x.icon, x.waits])).toEqual([
      ['a', 'checkpoint 1 · the plan', 'question', true],
      ['b', 'autopilot', 'running', false],
      ['c', 'starts after A, A', 'pending', false],
      ['d', 'ready to start', 'pending', false],
      ['e', 'PR open · merges after A', 'idle', false],
      ['f', 'take failed', 'failed', false],
      ['g', 'merged', 'done', false],
      ['h', 'paused-by-aliens', 'idle', false],
    ]);
  });

  it('a merge, a dead driver and a question are said in words', () => {
    const of = (kind: string) => runRows(ticketRun({ tickets: [runRow({ state: 'shipped' })], waiting: [{ kind, ticket: 'a', reason: 'r' }] }))[0];
    expect(of('merge')).toMatchObject({ line: 'ready to merge', icon: 'approval', waits: true });
    expect(of('lost').line).toBe('the driver stopped');
    expect(of('question').line).toBe('a question');
    expect(of('new-kind').line).toBe('new-kind');
  });
});

describe('runButtons', () => {
  const ops = (b: ReturnType<typeof runButtons>) => b.map((x) => x.id);
  const running = ticketRun({ tickets: [runRow({ state: 'running', phase: 'autopilot' })] });

  it('pause and cancel need an autopilot in flight', () => {
    expect(ops(runButtons(running, {}, false))).toEqual(['pause', 'cancel']);
    expect(ops(runButtons(ticketRun({ tickets: [runRow({ state: 'running', phase: 'framing' })] }), {}, false))).toEqual([]);
  });

  it('resume takes back a pending pause, or continues what rests at checkpoint 2', () => {
    const paused = { a: featureState({}, { id: 'a', ticketId: 'a' }, { control: { action: 'pause', at: '', by: 'cli' } }) };
    expect(ops(runButtons(running, paused, false))).toEqual(['resume', 'cancel']);
    const cp2 = ticketRun({ running: false, state: 'waiting', tickets: [runRow({ state: 'you', phase: 'cp2' })], waiting: [{ kind: 'cp2', ticket: 'a', reason: 'paused' }] });
    expect(ops(runButtons(cp2, {}, false))).toEqual(['resume']);
    // a question only a terminal may answer is not resumed from here
    expect(ops(runButtons({ ...cp2, waiting: [{ ...cp2.waiting[0], answerAt: 'terminal' }] }, {}, false))).toEqual([]);
  });

  it('names the tickets a row waits for, by title', () => {
    const r = ticketRun({ tickets: [runRow({ id: 'a', title: 'Invoice model' }), runRow({ id: 'b', state: 'waiting', waitingOn: ['a', 'gone'] })], waiting: [] });
    expect(runRows(r)[1].line).toBe('starts after Invoice model, gone');
  });

  it('a run that stays alive can be paused or stopped while nothing runs', () => {
    const alive = ticketRun({ paused: false, state: 'waiting', waiting: [{ kind: 'merge', ticket: 'a', reason: 'r' }], tickets: [runRow({ state: 'shipped', phase: 'pr' }), runRow({ id: 'b', state: 'waiting', waitingOn: ['a'] })] });
    expect(ops(runButtons(alive, {}, false))).toEqual(['pause', 'cancel']);
    expect(runButtons(alive, {}, true)[1].label).toBe('Stop the run now');
    expect(ops(runButtons({ ...alive, paused: true }, {}, false))).toEqual(['resume', 'cancel']);
    // the merge is the developer's; what depends on it is only next in line
    expect(runHeadline(alive)).toMatchObject({ label: '1 waits on you', tone: 'attention' });
    expect(runRows(alive)[1]).toMatchObject({ line: 'starts after A', icon: 'pending', waits: false });
  });

  it('a held queue whose orchestrator is gone offers to continue the run, or Resume alone', () => {
    const held = ticketRun({ running: false, paused: true, state: 'stopped', tickets: [runRow({ state: 'ready' })], waiting: [] });
    expect(runHeadline(held)).toMatchObject({ label: 'Paused', tone: 'idle' });
    expect(ops(runButtons(held, {}, false))).toEqual(['continue', 'resume']);
    expect(ops(runButtons({ ...held, paused: false }, {}, false))).toEqual(['continue']);
  });

  it('continue shows when a ticket can start and nothing would start it, or after a stop', () => {
    expect(ops(runButtons(ticketRun({ running: false, state: 'waiting', tickets: [runRow({ state: 'ready' })] }), {}, false))).toEqual(['continue']);
    expect(ops(runButtons(ticketRun({ running: false, state: 'stopped' }), {}, false))).toEqual(['continue']);
    expect(ops(runButtons(ticketRun({ running: false, state: 'done', tickets: [runRow({ state: 'done' })] }), {}, false))).toEqual([]);
  });

  it('cancel takes two clicks', () => {
    expect(runButtons(running, {}, false)[1]).toMatchObject({ label: 'Cancel…', armed: false });
    expect(runButtons(running, {}, true)[1]).toMatchObject({ label: 'Stop the stages now', armed: true });
  });

  it('continuing starts the epic again, or the same ids', () => {
    expect(runActionFor(ticketRun({ parallel: 3 }))).toEqual({ verb: 'run', tickets: ['billing'], parallel: 3 });
    expect(runActionFor(ticketRun({ epic: null, tickets: [runRow({ id: 'a' }), runRow({ id: 'b' })] }))).toEqual({ verb: 'run', tickets: ['a', 'b'], parallel: 2 });
  });
});

describe('epicStart', () => {
  const ts = [
    ticket({ id: 'billing', type: 'epic' }),
    ticket({ id: 'a', parent: 'billing', status: 'backlog' }),
    ticket({ id: 'b', parent: 'billing', status: 'validate' }),
    ticket({ id: 'c', parent: 'billing', status: 'rejected' }),
    ticket({ id: 'd', parent: 'other', status: 'backlog' }),
  ];
  it('counts the epic’s tickets and says what would hold it back', () => {
    expect(epicChildren(ts, 'billing').map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(epicStart(ts, 'billing')).toEqual({ can: true, note: '1 ticket is not validated yet (checkpoint 0): Cohorte cannot start it.' });
    expect(epicStart([ts[0], ts[1]], 'billing')).toEqual({ can: true, note: null });
    expect(epicStart([ts[0], ts[3]], 'billing')).toEqual({ can: false, note: 'This epic has no ticket to run yet.' });
    expect(epicStart([ts[0], ts[2]], 'billing')).toMatchObject({ can: false });
  });
});
