// FRAN-88 — the pure half of the Fleet's timeline: what each row draws, the axis, the links.

import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { FleetState, FleetStep } from '../../../contract/orchestrator';
import { fleetCards } from '../../lib/fleet-cards';
import { child, fleet, step } from './fleet.testutil';
import { axisTicks, axisTime, fleetTimeline, timelineTick, type FleetTimeline, type TimelineRow } from './fleet-timeline';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
/** The orchestrator's own start: 0:00 on the axis. */
const T0 = 1_700_000_000_000;
const at = (ms: number) => T0 + ms;

const orch = child('orch', 'running', { parentId: undefined, startedAt: T0 });

interface Scene {
  now?: number;
  running?: Record<string, number>;
  waiting?: Record<string, number>;
  over?: Partial<FleetState>;
  /** The orchestrator's session; null when it is not in the list. */
  root?: SessionMeta | null;
}

function draw(steps: FleetStep[], children: SessionMeta[], { now = at(10 * MIN), running = {}, waiting = {}, over, root = orch }: Scene = {}): FleetTimeline {
  const f = fleet(steps, over);
  const sessions = root ? [root, ...children] : children;
  return fleetTimeline({
    fleet: f,
    cards: fleetCards(f, sessions),
    sessions,
    runningSince: new Map(Object.entries(running)),
    waitingSince: new Map(Object.entries(waiting)),
    now,
  });
}

/** `session 10-50`: each bar's tone and its two ends, in percent of the axis. */
const bars = (row: TimelineRow) => row.bars.map((b) => `${b.tone} ${Math.round(b.from * 100)}-${Math.round(b.to * 100)}`);

describe('a row, by state', () => {
  it('running: pale up to the current turn, then solid up to now', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' })], [child('c1', 'running', { startedAt: at(MIN) })], { running: { c1: at(6 * MIN) } });
    expect(bars(rows[0])).toEqual(['session 10-60', 'turn 60-100']);
    expect(rows[0]).toMatchObject({ number: 1, name: 'a', icon: 'running', mark: null });
    expect(rows[0].label).toBe('Step 1, a: running, session since 1:00, current turn since 6:00');
  });

  it('running on its first turn: solid alone', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' })], [child('c1', 'running', { startedAt: at(2 * MIN) })], { running: { c1: at(2 * MIN) } });
    expect(bars(rows[0])).toEqual(['turn 20-100']);
  });

  it('needs you: pale up to the wait, then violet up to now', () => {
    const steps = [step(1, 'a', 'active', { sessionId: 'c1' }), step(2, 'b', 'active', { sessionId: 'c2' })];
    const kids = [child('c1', 'awaiting_approval', { startedAt: at(MIN) }), child('c2', 'awaiting_input', { startedAt: at(MIN) })];
    const { rows } = draw(steps, kids, { running: { c1: at(MIN), c2: at(MIN) }, waiting: { c1: at(8 * MIN), c2: at(5 * MIN) } });
    expect(rows.map(bars)).toEqual([
      ['session 10-80', 'waiting 80-100'],
      ['session 10-50', 'waiting 50-100'],
    ]);
    expect(rows.map((r) => r.icon)).toEqual(['approval', 'question']);
    expect(rows[0].label).toBe('Step 1, a: waiting for your approval, session since 1:00, waiting since 8:00');
    expect(rows[1].label).toContain('waiting for your answer');
  });

  it('done and failed: pale up to the end of the step, whatever the session did next', () => {
    const steps = [step(1, 'a', 'done', { sessionId: 'c1', endedAt: at(5 * MIN) }), step(2, 'b', 'failed', { sessionId: 'c2', endedAt: at(3 * MIN) }), step(3, 'c', 'queued')];
    const kids = [child('c1', 'running', { startedAt: at(MIN), lastActivityAt: at(9 * MIN) }), child('c2', 'error', { startedAt: at(MIN) })];
    const { rows } = draw(steps, kids, { running: { c1: at(8 * MIN) } });
    expect(rows.map(bars)).toEqual([['done 10-50'], ['failed 10-30'], []]);
    expect(rows[0].label).toBe('Step 1, a: done, from 1:00 to 5:00');
    expect(rows[1].label).toBe('Step 2, b: failed, from 1:00 to 3:00');
  });

  it('a done step whose session asks again is open once more', () => {
    const steps = [step(1, 'a', 'done', { sessionId: 'c1', endedAt: at(3 * MIN) })];
    const { rows } = draw(steps, [child('c1', 'awaiting_approval', { startedAt: at(MIN) })], { waiting: { c1: at(9 * MIN) } });
    expect(bars(rows[0])).toEqual(['session 10-90', 'waiting 90-100']);
  });

  it('queued: nothing on the axis', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' }), step(2, 'b', 'queued', { afterKeys: ['r1:1'] })], []);
    expect(rows[1]).toMatchObject({ kind: 'queued', bars: [], mark: null, icon: 'pending', label: 'Step 2, b: queued, after 1' });
  });

  it('no session: "did not start" at the moment it failed, "starting" while it is reserved', () => {
    const { rows } = draw([step(1, 'a', 'failed', { endedAt: at(4 * MIN) }), step(2, 'b', 'active')], []);
    expect(rows[0]).toMatchObject({ bars: [], mark: { at: 0.4, text: 'did not start' }, label: 'Step 1, a: failed, did not start' });
    expect(rows[1]).toMatchObject({ bars: [], mark: { at: 1, text: 'starting' }, label: 'Step 2, b: starting' });
  });

  it('a dropped step has no row, and the numbers are the painted ones', () => {
    const { rows, done } = draw([step(1, 'a', 'dropped'), step(2, 'b', 'queued')], []);
    expect(rows.map((r) => [r.number, r.name])).toEqual([[1, 'b']]);
    expect(done).toBe('0 of 1 done');
  });
});

describe('a missing date gives a plainer row, never a wrong bar', () => {
  it('no turn start: the pale bar alone', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' })], [child('c1', 'running', { startedAt: at(MIN) })]);
    expect(bars(rows[0])).toEqual(['session 10-100']);
  });

  it('no wait start: the pale bar alone, still said to be waiting', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' })], [child('c1', 'awaiting_input', { startedAt: at(MIN) })], { running: { c1: at(2 * MIN) } });
    expect(bars(rows[0])).toEqual(['session 10-100']);
    expect(rows[0].label).toContain('waiting for your answer');
  });

  it('no end: no bar, since the last activity is not the end', () => {
    const { rows } = draw([step(1, 'a', 'done', { sessionId: 'c1' }), step(2, 'b', 'queued')], [child('c1', 'idle', { startedAt: at(MIN), lastActivityAt: at(5 * MIN) })]);
    expect(rows[0]).toMatchObject({ bars: [], mark: { at: 0.1, text: 'done, end unknown' } });
  });

  it('an undated failure, or a session that is gone: words, at the end when it is known', () => {
    const steps = [
      step(1, 'a', 'failed'),
      step(2, 'b', 'done', { sessionId: 'gone', endedAt: at(5 * MIN) }),
      step(3, 'c', 'done', { sessionId: 'gone' }),
      step(4, 'd', 'queued'),
    ];
    expect(draw(steps, []).rows.map((r) => r.mark)).toEqual([{ at: null, text: 'did not start' }, { at: 0.5, text: 'done' }, { at: null, text: 'done' }, null]);
  });

  // The core sets every session's `startedAt` to the time of the load; `endedAt` is persisted.
  it('after a restart, a reloaded session has no start', () => {
    const load = at(2 * HOUR);
    const reloaded = (id: string, status: SessionMeta['status'] = 'idle') => child(id, status, { startedAt: load });
    const steps = [
      step(1, 'ended', 'done', { sessionId: 'c1', endedAt: at(5 * MIN) }),
      step(2, 'killed', 'failed', { sessionId: 'c2', endedAt: load + 40 }),
      step(3, 'undated', 'done', { sessionId: 'c3' }),
      step(4, 'again', 'done', { sessionId: 'c4', endedAt: at(6 * MIN) }),
      step(5, 'new', 'active', { sessionId: 'c5' }),
    ];
    const kids = [reloaded('c1'), reloaded('c2'), reloaded('c3'), reloaded('c4', 'awaiting_approval'), child('c5', 'running', { startedAt: load + HOUR })];
    const { rows, now } = draw(steps, kids, { now: load + 2 * HOUR, waiting: { c4: load + HOUR }, root: reloaded('orch') });
    expect(rows[0]).toMatchObject({ bars: [], mark: { at: 0, text: 'done' } });
    expect(rows[1]).toMatchObject({ bars: [], mark: { text: 'failed' } });
    expect(rows[2]).toMatchObject({ bars: [], mark: { at: null, text: 'done' } });
    expect(rows[3].bars.map((b) => b.tone)).toEqual(['waiting']);
    expect(rows[4].bars.map((b) => b.tone)).toEqual(['session']);
    expect(now).toBe('3:55:00'); // counted from the earliest date known, not from the reload
  });

  it('a reloaded session with nothing else known says its state in words', () => {
    const root = child('orch', 'idle', { startedAt: at(HOUR) });
    const { rows } = draw([step(1, 'a', 'done', { sessionId: 'c1' })], [child('c1', 'awaiting_input', { startedAt: at(HOUR) })], { now: at(2 * HOUR), root });
    expect(rows[0]).toMatchObject({ bars: [], mark: { at: 1, text: 'waiting' } });
  });

  it('a clock behind the dates never draws backwards', () => {
    const { rows } = draw([step(1, 'a', 'active', { sessionId: 'c1' })], [child('c1', 'running', { startedAt: at(10 * MIN + 400) })], { running: { c1: at(10 * MIN + 900) } });
    expect(rows[0].bars.map((b) => b.tone)).toEqual(['session']);
    for (const b of rows[0].bars) expect(b.to).toBeGreaterThan(b.from);
  });
});

describe('the span', () => {
  const running = step(1, 'a', 'active', { sessionId: 'c1' });

  it('starts with the orchestrator, so that "now" reads as the clock of the session header', () => {
    expect(draw([running], [child('c1', 'running', { startedAt: at(MIN) })], { now: at(12 * MIN + 40 * SEC) }).now).toBe('12:40');
  });

  it('starts with the first session when the orchestrator is not in the list', () => {
    const { rows, now } = draw([running], [child('c1', 'running', { startedAt: at(MIN) })], { root: null });
    expect(bars(rows[0])).toEqual(['session 0-100']);
    expect(now).toBe('9:00');
  });

  it('stops at the last end, with no "now", once every step has settled', () => {
    const steps = [step(1, 'a', 'done', { sessionId: 'c1', endedAt: at(4 * MIN) }), step(2, 'b', 'failed', { endedAt: at(8 * MIN) })];
    const { rows, now } = draw(steps, [child('c1', 'idle', { startedAt: at(2 * MIN) })], { now: at(5 * HOUR) });
    expect(now).toBeNull();
    expect(bars(rows[0])).toEqual(['done 25-50']);
    expect(rows[1].mark?.at).toBe(1);
  });

  it('holds plans accepted one after the other on one axis, numbered across them', () => {
    const steps = [
      step(1, 'a', 'done', { sessionId: 'c1', endedAt: at(10 * MIN) }),
      step(1, 'b', 'done', { key: 'r2:1', requestId: 'r2', sessionId: 'c2', endedAt: at(80 * MIN) }),
      step(2, 'c', 'queued', { key: 'r2:2', requestId: 'r2', afterKeys: ['r2:1', 'r3:1'] }),
      step(1, 'd', 'active', { key: 'r3:1', requestId: 'r3', sessionId: 'c3' }),
    ];
    const kids = [child('c1', 'idle', { startedAt: at(1) }), child('c2', 'idle', { startedAt: at(60 * MIN) }), child('c3', 'running', { startedAt: at(90 * MIN) })];
    const { rows, links, next } = draw(steps, kids, { now: at(100 * MIN) });
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3, 4]);
    expect(rows.map(bars)).toEqual([['done 0-10'], ['done 60-80'], [], ['session 90-100']]);
    expect(links.map((l) => [l.from, l.to])).toEqual([
      [1, 2],
      [3, 2],
    ]);
    expect(next).toBe('c starts when 4 finishes');
  });

  it('may be empty, or an instant', () => {
    expect(draw([step(1, 'a', 'failed')], [], { root: null })).toMatchObject({ ticks: [], now: null });
    const { rows } = draw([running], [child('c1', 'starting', { startedAt: at(1) })], { now: at(20) });
    for (const b of rows[0].bars) expect(b.from >= 0 && b.to <= 1).toBe(true);
  });
});

describe('the axis', () => {
  const labels = (span: number) => axisTicks(span, true).map((t) => t.label);

  it('steps by a round duration, from seconds to days', () => {
    expect(labels(4 * SEC)).toEqual(['0:00', '0:01', '0:02', '0:03', null]);
    expect(labels(50 * SEC)).toEqual(['0:00', '0:15', '0:30', null]);
    expect(labels(12 * MIN + 40 * SEC)).toEqual(['0:00', '5:00', '10:00']); // Figma 60c
    expect(labels(28 * MIN + 10 * SEC)).toEqual(['0:00', '10:00', '20:00']); // Figma 60d
    expect(labels(4.5 * HOUR)).toEqual(['0:00', '2:00:00', null]);
    expect(labels(28 * HOUR)).toEqual(['0:00', '12:00:00', null]);
    expect(labels(40 * 24 * HOUR).length).toBeLessThanOrEqual(5);
  });

  it('drops a label the one of "now" would cover, and keeps its line', () => {
    const span = 10 * MIN + 10 * SEC;
    expect(axisTicks(span, true).pop()?.label).toBeNull();
    expect(axisTicks(span, false).pop()?.label).toBe('10:00');
  });

  it('reads like the mock: no leading zero', () => {
    expect([0, 65 * SEC, 12 * MIN + 40 * SEC, HOUR + 5 * SEC, -5].map(axisTime)).toEqual(['0:00', '1:05', '12:40', '1:00:05', '0:00']);
  });
});

describe('the links', () => {
  const live = (n: number) => step(n, `s${n}`, 'active', { sessionId: `c${n}` });
  const queued = (n: number, ...after: number[]) => step(n, `s${n}`, 'queued', { afterKeys: after.map((a) => `r1:${a}`) });

  it('join a queued step to each step it waits on, marked when that one failed', () => {
    const { links, rows } = draw([live(1), step(2, 's2', 'failed', { endedAt: at(MIN) }), step(3, 's3', 'dropped'), queued(4, 1, 2, 3, 9)], []);
    expect(links).toEqual([
      { from: 0, to: 2, lane: 0, side: 'time', blocked: false },
      { from: 1, to: 2, lane: 0, side: 'time', blocked: true },
    ]);
    expect(rows[2].label).toBe("Step 3, s4: queued, won't start on its own, after 1 · 2");
  });

  it('take a lane of their own when they would overlap, and share one otherwise', () => {
    const { links } = draw([live(1), live(2), queued(3, 1), queued(4, 2), live(5), queued(6, 5)], []);
    expect(links.map((l) => l.lane)).toEqual([0, 1, 0]);
  });

  it('run on the other side of the chips between two queued steps', () => {
    const { links } = draw([live(1), queued(2, 1), queued(3, 2)], []);
    expect(links.map((l) => [l.from, l.to, l.side, l.lane])).toEqual([
      [0, 1, 'time', 0],
      [1, 2, 'queue', 0],
    ]);
  });
});

describe('the head', () => {
  const a = step(1, 'a', 'active', { sessionId: 'c1' });
  const b = step(2, 'b', 'active', { sessionId: 'c2' });
  const next = (steps: FleetStep[], over: Partial<FleetState> = {}) => draw(steps, [], { over }).next;

  it('counts the steps done', () => {
    expect(draw([a, step(2, 'x', 'done', { sessionId: 'gone' })], []).done).toBe('1 of 2 done');
  });

  it('says what the next step waits on, finished dependencies left out', () => {
    expect(next([a, b, step(3, 'e2e', 'queued', { afterKeys: ['r1:1', 'r1:2'] })])).toBe('e2e starts when 1 · 2 finish');
    expect(next([a, step(2, 'x', 'done'), step(3, 'e2e', 'queued', { afterKeys: ['r1:1', 'r1:2'] })])).toBe('e2e starts when 1 finishes');
    expect(next([a])).toBeNull();
  });

  it('says what else holds it', () => {
    expect(next([a, step(2, 'e2e', 'queued')], { paused: true })).toBe('e2e · held: fleet paused');
  });

  it('prefers a step that can still start, and names a dependency that did not finish', () => {
    const dead = [a, step(2, 'x', 'failed'), step(3, 'y', 'dropped'), step(4, 'e2e', 'queued', { afterKeys: ['r1:1', 'r1:2', 'r1:3'] })];
    expect(next(dead)).toBe("e2e won't start: 2 · y did not finish");
    expect(next([...dead, step(5, 'docs', 'queued', { afterKeys: ['r1:1'] })])).toBe('docs starts when 1 finishes');
  });
});

describe('the clock', () => {
  it("is the cards' own: every second while one runs, slower when steps only wait, still once settled", () => {
    const kids = [child('c1', 'running'), child('c2', 'idle')];
    const tick = (...steps: FleetStep[]) => timelineTick(fleetCards(fleet(steps), kids));
    const done = step(2, 'b', 'done', { sessionId: 'c2' });
    expect(tick(step(1, 'a', 'active', { sessionId: 'c1' }), done)).toBe(1000);
    expect(tick(done, step(3, 'c', 'queued'))).toBe(30_000);
    expect(tick(step(3, 'c', 'queued'))).toBe(30_000);
    expect(tick(done, step(3, 'c', 'failed'))).toBeNull();
  });
});
