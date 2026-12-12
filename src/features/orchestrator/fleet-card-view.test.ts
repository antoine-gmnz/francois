// FRAN-85 — the pure half of the fleet cards: their order, what re-renders one, its clock, its
// step line, and what a queued card waits on.

import { describe, expect, it } from 'vitest';
import type { AppError, PermissionAsk } from '../../../contract/common';
import type { ConversationBlock } from '../../../contract/conversation-view';
import { fleetCards, type FleetCardKind } from '../../lib/fleet-cards';
import {
  activeLine,
  askCommand,
  askTitle,
  cardStateKind,
  failedLine,
  fleetCardGroups,
  fleetCardTick,
  fleetCardTime,
  fleetMarkLive,
  fleetTick,
  lastSaid,
  queuedWait,
  sameCard,
} from './fleet-card-view';
import { child, fleet, step } from './fleet.testutil';
import { fleetCounts } from './fleet-view';

describe('fleetCardGroups', () => {
  const steps = [
    step(1, 'done-1', 'done', { sessionId: 'c1' }),
    step(2, 'failed-2', 'failed'),
    step(3, 'run-3', 'active', { sessionId: 'c3' }),
    step(4, 'queued-4', 'queued'),
    step(5, 'ask-5', 'active', { sessionId: 'c5' }),
    step(6, 'dropped-6', 'dropped'),
    step(7, 'failed-7', 'failed'),
    step(8, 'run-8', 'active'),
    step(9, 'question-9', 'done', { sessionId: 'c9' }),
    step(10, 'done-10', 'done', { sessionId: 'gone' }),
  ];
  const cards = fleetCards(fleet(steps), [child('c1', 'idle'), child('c3', 'running'), child('c5', 'awaiting_approval'), child('c9', 'awaiting_input')]);
  const names = (list: typeof cards) => list.map((c) => c.step.step.name);

  it('puts what waits on you first, then running, then failed and queued together, then done — plan order inside each', () => {
    const g = fleetCardGroups(cards);
    expect(names(g.needsYou)).toEqual(['ask-5', 'question-9']);
    expect(names(g.active)).toEqual(['run-3', 'run-8']);
    expect(names(g.pending)).toEqual(['failed-2', 'queued-4', 'failed-7']);
    expect(names(g.done)).toEqual(['done-1', 'done-10']);
  });

  it('paints exactly the cards the strip counts', () => {
    const g = fleetCardGroups(cards);
    const painted = [...g.needsYou, ...g.active, ...g.pending, ...g.done];
    const of = (kind: FleetCardKind) => painted.filter((c) => c.kind === kind).length;
    expect(painted).toHaveLength(cards.length);
    expect(fleetCounts(cards)).toEqual({ running: of('active'), needsYou: of('needsYou'), done: of('done'), queued: of('queued'), failed: of('failed') });
  });
});

describe('sameCard — what lets a card skip a render', () => {
  const f = fleet([step(1, 'a', 'active', { sessionId: 'c1' }), step(2, 'b', 'active', { sessionId: 'c2' })]);
  const a = child('c1', 'running');
  const b = child('c2', 'running');
  const before = fleetCards(f, [a, b]);

  it("one child's stream changes that child's card alone", () => {
    const after = fleetCards(f, [{ ...a, contextUsedTokens: 9, lastActivityAt: 9 }, b]);
    expect(after.map((c, i) => sameCard(before[i], c))).toEqual([false, true]);
  });

  it('a fleet.update that repeats the steps off the wire changes none', () => {
    const after = fleetCards(structuredClone({ ...f, meters: { ...f.meters, tokensUsed: 5 } }), [a, b]);
    expect(after.map((c, i) => sameCard(before[i], c))).toEqual([true, true]);
  });

  it('a step that moved on changes its card', () => {
    const after = fleetCards(fleet([{ ...f.steps[0], state: 'done' }, f.steps[1]]), [a, b]);
    expect(after.map((c, i) => sameCard(before[i], c))).toEqual([false, true]);
  });
});

describe("a card's clock", () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active', { sessionId: 'c2' }),
    step(3, 'c', 'done', { sessionId: 'c3' }),
    step(4, 'd', 'queued'),
    step(5, 'e', 'failed'),
    step(6, 'f', 'active'),
  ]);
  const [active, needs, done, queued, failed, starting] = fleetCards(f, [child('c1', 'running'), child('c2', 'awaiting_approval'), child('c3', 'idle')]);

  it('labels each kind', () => {
    expect(fleetCardTime(active, 65_000, 5_000)).toBe('01:00');
    expect(fleetCardTime(needs, 125_000, 5_000)).toBe('waiting 2m');
    expect(fleetCardTime(done, 360_000, undefined)).toBe('done 6m');
    expect(fleetCardTime(queued, 0, undefined)).toBe('queued');
    expect(fleetCardTime(failed, 0, undefined)).toBe('failed');
    expect(fleetCardTime(starting, 0, undefined)).toBe('starting');
  });

  it('says it waits, with no duration, when the start of the wait is unknown or only just passed (FR-22a)', () => {
    expect(fleetCardTime(needs, 120_000, undefined)).toBe('waiting');
    expect(fleetCardTime(needs, 8_000, 5_000)).toBe('waiting');
    expect(fleetCardTime(needs, 35_000, 5_000)).toBe('waiting 30s');
  });

  it('ticks every second while live, slowly once settled, never where it is a word', () => {
    expect([active, needs, done, queued, failed, starting].map(fleetCardTick)).toEqual([1000, 1000, 30_000, null, null, null]);
  });
});

describe('when a step ended', () => {
  it('is its recorded date, which the session going on does not move', () => {
    const [card] = fleetCards(fleet([step(1, 'a', 'done', { sessionId: 'c1', endedAt: 60_000 })]), [child('c1', 'running', { lastActivityAt: 400_000 })]);
    expect(fleetCardTime(card, 420_000, undefined)).toBe('done 6m');
  });

  it('is known even once the session is gone', () => {
    const [card] = fleetCards(fleet([step(1, 'a', 'done', { sessionId: 'gone', endedAt: 60_000 })]), []);
    expect(fleetCardTime(card, 420_000, undefined)).toBe('done 6m');
    expect(fleetCardTick(card)).toBe(30_000);
  });
});

describe("the pane's clock", () => {
  it('ticks every second while a session is live, slowly when there is only an age to keep, then stops', () => {
    const kids = [child('c1', 'running'), child('c2', 'idle')];
    const tick = (...steps: Parameters<typeof fleet>[0]) => fleetTick(fleetCards(fleet(steps), kids));
    const done = step(2, 'b', 'done', { sessionId: 'c2' });
    expect(tick(step(1, 'a', 'active', { sessionId: 'c1' }), done)).toBe(1000);
    expect(tick(done, step(3, 'c', 'failed'))).toBe(30_000);
    expect(tick(step(3, 'c', 'queued'))).toBe(30_000);
    expect(tick(step(3, 'c', 'failed'))).toBeNull();
    expect(tick()).toBeNull();
  });
});

describe('what an approval asks for', () => {
  const ask = (over: Partial<PermissionAsk>): PermissionAsk => ({ toolName: 'Bash', summary: '', inputJson: '{}', cwd: '/r', pattern: '', patternLabel: '', ...over });

  it('names the program its rule covers', () => {
    expect(askTitle(ask({ summary: 'git push origin feat/x', pattern: 'Bash(git push:*)' }))).toBe('wants to run git push');
  });

  it('never names a chained or unparsed command by its first program', () => {
    expect(askTitle(ask({ summary: 'cd x && rm -rf y', pattern: 'Bash(cd x && rm -rf y)' }))).toBe('wants to run a command');
    expect(askTitle(ask({ summary: 'npm test', pattern: '' }))).toBe('wants to run a command');
  });

  it('names the file of an edit, and the tool it has no verb for', () => {
    expect(askTitle(ask({ toolName: 'Edit', summary: '/r/src/charge.ts' }))).toBe('wants to edit charge.ts');
    expect(askTitle(ask({ toolName: 'mcp__linear__create' }))).toBe('wants to use mcp__linear__create');
  });

  it('gives the exact command, however long and on however many lines', () => {
    const command = `npm run build && \\\n  ${'x'.repeat(300)}`;
    expect(askCommand(ask({ summary: command }))).toEqual({ prefix: '$', text: command });
    expect(askCommand(ask({ toolName: 'Edit', summary: '/r/src/charge.ts' }))).toEqual({ prefix: 'Edit', text: '/r/src/charge.ts' });
  });

  it('shows the input of a tool the core cannot summarise', () => {
    expect(askCommand(ask({ toolName: 'mcp__linear__create', inputJson: '{ "title": "a" }' }))).toEqual({ prefix: 'mcp__linear__create', text: '{ "title": "a" }' });
    expect(askCommand(ask({ toolName: 'mcp__linear__list' }))).toEqual({ prefix: 'mcp__linear__list', text: '' });
  });
});

describe('cardStateKind', () => {
  it('badges each kind, a question apart from an approval', () => {
    expect(cardStateKind({ kind: 'active', ask: null })).toBe('running');
    expect(cardStateKind({ kind: 'needsYou', ask: 'approval' })).toBe('approval');
    expect(cardStateKind({ kind: 'needsYou', ask: 'question' })).toBe('question');
    expect(cardStateKind({ kind: 'done', ask: null })).toBe('done');
    expect(cardStateKind({ kind: 'failed', ask: null })).toBe('failed');
    expect(cardStateKind({ kind: 'queued', ask: null })).toBe('pending');
  });
});

describe("a card's line", () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active'),
    step(3, 'c', 'failed', { error: { code: 'INTERNAL', message: 'boom' } as AppError }),
    step(4, 'd', 'failed'),
  ]);
  const [running, reserved, failed, bare] = fleetCards(f, [child('c1', 'running')]);

  it("names the step in flight in the transcript's words", () => {
    expect(activeLine(running, { blockId: 'b', tool: 'Edit', target: 'src/api.ts', at: 0 })).toEqual({ verb: 'Edit', target: 'src/api.ts' });
  });

  it('between two tools it is working; before its session exists it is starting', () => {
    expect(activeLine(running, undefined)).toEqual({ verb: 'Working…', target: '' });
    expect(activeLine(reserved, undefined)).toEqual({ verb: 'Starting…', target: '' });
  });

  it("a failure says the core's message", () => {
    expect(failedLine(failed)).toBe('boom');
    expect(failedLine(bare)).toBe('Failed');
  });
});

describe('lastSaid — the last known line of a finished session', () => {
  const said = (text: string) => ({ kind: 'assistant', blockId: text, isStreaming: false, text }) as unknown as ConversationBlock;
  const tool = { kind: 'tool', blockId: 't', isStreaming: false, tool: 'Bash', summary: 'npm test' } as unknown as ConversationBlock;

  it('opens the last thing the assistant said, whatever ran after it', () => {
    expect(lastSaid([said('First'), said('Changelog written.\n\nDetails follow.'), tool])).toBe('Changelog written.');
  });

  it('reads past the markdown around a line', () => {
    expect(lastSaid([said('\n## **Done** — see `CHANGELOG.md`\n- one')])).toBe('Done — see CHANGELOG.md');
    expect(lastSaid([said('- [x] Wrote notes')])).toBe('Wrote notes');
    expect(lastSaid([said('```\ncode\n```\nAll green')])).toBe('All green');
    expect(lastSaid([said('Renamed snake_case_name in [api](./api.ts)')])).toBe('Renamed snake_case_name in api');
  });

  it('skips a message with no words, and has nothing to say with none', () => {
    expect(lastSaid([said('Wrote it'), said('---')])).toBe('Wrote it');
    expect(lastSaid([tool])).toBeNull();
    expect(lastSaid([])).toBeNull();
  });
});

describe('queuedWait', () => {
  const states = (w: ReturnType<typeof queuedWait>) => w.deps.map((d) => [d.name, d.state, d.gone]);

  it('gives the live state of each dependency, and no note while they are the whole reason', () => {
    const f = fleet([
      step(1, 'orbit-api', 'active', { sessionId: 'c1' }),
      step(2, 'billing', 'active', { sessionId: 'c2' }),
      step(3, 'notes', 'done'),
      step(4, 'e2e', 'queued', { afterKeys: ['r1:1', 'r1:2', 'r1:3'] }),
    ]);
    const w = queuedWait(f.steps[3], f, [child('c1', 'running'), child('c2', 'awaiting_approval')]);
    expect(states(w)).toEqual([
      ['orbit-api', 'running', null],
      ['billing', 'approval', null],
      ['notes', 'done', null],
    ]);
    expect(w.note).toBeNull();
    expect(w.blocked).toBe(false);
  });

  it('shows a dependency that failed, was dropped or is unknown, and says it will not start on its own', () => {
    const f = fleet([step(1, 'a', 'failed'), step(2, 'b', 'dropped'), step(3, 'c', 'queued', { afterKeys: ['r1:1', 'r1:2', 'r9:9'] })]);
    const w = queuedWait(f.steps[2], f, []);
    expect(states(w)).toEqual([
      ['a', 'failed', 'failed'],
      ['b', 'failed', 'dropped'],
      ['unknown step', 'failed', 'unknown'],
    ]);
    expect(w.note).toBe("Won't start on its own: a, b and an unknown step did not finish");
    expect(w.blocked).toBe(true);
  });

  it('a done dependency that asks again shows the ask', () => {
    const f = fleet([step(1, 'a', 'done', { sessionId: 'c1' }), step(2, 'b', 'queued', { afterKeys: ['r1:1'] })]);
    expect(queuedWait(f.steps[1], f, [child('c1', 'awaiting_input')]).deps[0].state).toBe('question');
  });

  it('is held by a paused fleet, then by a spent budget', () => {
    const s = step(1, 'a', 'queued');
    expect(queuedWait(s, fleet([s], { paused: true }), []).note).toBe('Held: fleet paused');
    expect(queuedWait(s, fleet([s], {}, { tokensUsed: 3_000_000, tokenBudget: 3_000_000 }), []).note).toBe('Held: budget reached');
  });

  it('waits for a slot when every dependency is done and the slots are full', () => {
    const done = step(1, 'a', 'done');
    const s = step(2, 'b', 'queued', { afterKeys: ['r1:1'] });
    expect(queuedWait(s, fleet([done, s], {}, { active: 4, maxParallel: 4 }), []).note).toBe('Waits for a free slot');
    expect(queuedWait(s, fleet([done, s], {}, { active: 1, maxParallel: 4 }), []).note).toBe('Starting…');
  });
});

describe('fleetMarkLive (FRAN-56 / TC-8)', () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active', { sessionId: 'c2' }),
    step(3, 'c', 'active', { sessionId: 'c3' }),
    step(4, 'd', 'active'),
    step(5, 'e', 'done', { sessionId: 'c5' }),
    step(6, 'f', 'queued'),
    step(7, 'g', 'failed', { sessionId: 'c7' }),
  ]);
  const cards = fleetCards(f, [child('c1', 'running'), child('c2', 'awaiting_approval'), child('c3', 'idle'), child('c5', 'running'), child('c7', 'running')]);

  it('animates only a started child that is writing right now', () => {
    expect(cards.map(fleetMarkLive)).toEqual([true, false, false, false, false, false, false]);
  });
});
