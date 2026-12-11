// orchestrator §8 "60" — the Fleet pane's pure half: card kinds, the meter strip, the queued
// card's "starts when / held" line, the Start-now refusal, the Conductor's watching footer.

import { describe, expect, it } from 'vitest';
import type { AppError, SessionMeta, SessionStatus } from '../../../contract/common';
import type { FleetState, FleetStep, FleetStepState, PlanStep } from '../../../contract/orchestrator';
import {
  afterLabel,
  conductorSummary,
  fleetAskBlock,
  fleetAskPreview,
  fleetMetaLine,
  fleetRowOpen,
  fleetRowPreview,
  fleetRowTime,
  fleetContext,
  fleetDiffLine,
  fleetCountItems,
  fleetMarkLive,
  fleetCounts,
  needsYouNotices,
  parallelMeter,
  queuedLine,
  startNowRefusal,
  stepWhere,
  watchingLine,
} from './fleet-view';
import { fleetCardKind, fleetCards, formatTokenCount, tokenMeter } from '../../lib/fleet-cards';

function plan(name: string, over: Partial<PlanStep> = {}): PlanStep {
  return {
    name,
    task: `do ${name}`,
    projectId: 'p1',
    projectName: 'orbit',
    modelId: 'm',
    modelLabel: 'Opus',
    permissionMode: 'acceptEdits',
    worktree: true,
    branch: `feat/${name}`,
    baseRef: 'main',
    after: [],
    ...over,
  };
}

function step(index: number, name: string, state: FleetStepState, over: Partial<FleetStep> = {}): FleetStep {
  return { key: `r1:${index}`, requestId: 'r1', index, step: plan(name), state, afterKeys: [], ...over };
}

function child(id: string, status: SessionStatus, over: Partial<SessionMeta> = {}): SessionMeta {
  return { id, name: id, status, parentId: 'orch', startedAt: 0, lastActivityAt: 0, contextUsedTokens: 0, contextLimitTokens: 0, ...over } as SessionMeta;
}

function fleet(steps: FleetStep[], over: Partial<FleetState> = {}, meters: Partial<FleetState['meters']> = {}): FleetState {
  return {
    orchestratorId: 'orch',
    paused: false,
    steps,
    meters: { active: 0, maxParallel: 4, sessions: steps.length, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000, ...meters },
    ...over,
  };
}

describe('fleetCardKind', () => {
  it('maps each step state onto its card', () => {
    expect(fleetCardKind(step(1, 'a', 'active', { sessionId: 'c1' }), child('c1', 'running'))).toEqual({ kind: 'active', ask: null });
    expect(fleetCardKind(step(1, 'a', 'done', { sessionId: 'c1' }), child('c1', 'idle'))).toEqual({ kind: 'done', ask: null });
    expect(fleetCardKind(step(1, 'a', 'failed'), undefined)).toEqual({ kind: 'failed', ask: null });
    expect(fleetCardKind(step(1, 'a', 'queued'), undefined)).toEqual({ kind: 'queued', ask: null });
  });

  it('is needs-you when the child is parked on an approval or a question', () => {
    expect(fleetCardKind(step(1, 'a', 'active', { sessionId: 'c1' }), child('c1', 'awaiting_approval'))).toEqual({ kind: 'needsYou', ask: 'approval' });
    expect(fleetCardKind(step(1, 'a', 'active', { sessionId: 'c1' }), child('c1', 'awaiting_input'))).toEqual({ kind: 'needsYou', ask: 'question' });
  });

  it('a done step whose child is blocked again in a later turn still needs you (the strip agrees with needsYouCount)', () => {
    expect(fleetCardKind(step(1, 'a', 'done', { sessionId: 'c1' }), child('c1', 'awaiting_approval'))).toEqual({ kind: 'needsYou', ask: 'approval' });
  });

  it('an active reservation (no session yet) or a vanished child is plainly active', () => {
    expect(fleetCardKind(step(1, 'a', 'active'), undefined)).toEqual({ kind: 'active', ask: null });
    expect(fleetCardKind(step(1, 'a', 'active', { sessionId: 'gone' }), undefined)).toEqual({ kind: 'active', ask: null });
  });

  it('a failed step stays failed whatever its child does', () => {
    expect(fleetCardKind(step(1, 'a', 'failed', { sessionId: 'c1' }), child('c1', 'awaiting_input'))).toEqual({ kind: 'failed', ask: null });
  });
});

describe('fleetCards', () => {
  it('keeps the store order, drops dropped steps, numbers by painted position and joins the child', () => {
    const steps = [
      step(1, 'a', 'active', { sessionId: 'c1' }),
      step(2, 'b', 'dropped'),
      step(3, 'c', 'queued'),
      { ...step(1, 'd', 'queued'), key: 'r2:1', requestId: 'r2' },
    ];
    const cards = fleetCards(fleet(steps), [child('c1', 'running')]);
    expect(cards.map((c) => [c.number, c.step.step.name, c.kind])).toEqual([
      [1, 'a', 'active'],
      [2, 'c', 'queued'],
      [3, 'd', 'queued'],
    ]);
    expect(cards[0].child?.id).toBe('c1');
    expect(cards[1].child).toBeNull();
  });

  it('a step whose child no longer exists keeps its card, without a child', () => {
    const cards = fleetCards(fleet([step(1, 'a', 'done', { sessionId: 'gone' })]), []);
    expect(cards).toHaveLength(1);
    expect(cards[0].child).toBeNull();
    expect(cards[0].kind).toBe('done');
  });

  it('is empty for no fleet', () => {
    expect(fleetCards(undefined, [])).toEqual([]);
  });
});

describe('fleetCounts / fleetCountItems', () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active', { sessionId: 'c2' }),
    step(3, 'c', 'active', { sessionId: 'c3' }),
    step(4, 'd', 'done', { sessionId: 'c4' }),
    step(5, 'e', 'queued'),
  ]);
  const sessions = [child('c1', 'running'), child('c2', 'awaiting_approval'), child('c3', 'running'), child('c4', 'idle')];

  it('counts from the same kinds the cards use (running excludes the blocked one)', () => {
    expect(fleetCounts(fleetCards(f, sessions))).toEqual({ running: 2, needsYou: 1, done: 1, queued: 1, failed: 0 });
  });

  it('labels the non-zero counts in the strip order', () => {
    expect(fleetCountItems({ running: 2, needsYou: 1, done: 0, queued: 1, failed: 1 })).toEqual([
      { key: 'running', label: '2 running' },
      { key: 'needsYou', label: '1 needs you' },
      { key: 'queued', label: '1 queued' },
      { key: 'failed', label: '1 failed' },
    ]);
    expect(fleetCountItems({ running: 0, needsYou: 0, done: 0, queued: 0, failed: 0 })).toEqual([]);
  });
});

describe('meters', () => {
  it('formats token figures compactly', () => {
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(950)).toBe('950');
    expect(formatTokenCount(250_000)).toBe('250K');
    expect(formatTokenCount(1_200_000)).toBe('1.2M');
    expect(formatTokenCount(3_000_000)).toBe('3M');
    expect(formatTokenCount(12_345)).toBe('12.3K');
  });

  it('reads the token meter, prefixed ~ with a tooltip when partial', () => {
    const m = fleet([], {}, { tokensUsed: 1_200_000, tokenBudget: 3_000_000 }).meters;
    expect(tokenMeter(m)).toEqual({ text: '1.2M / 3M', fraction: 0.4, title: null, reached: false });
    expect(tokenMeter({ ...m, tokensPartial: true })).toEqual({
      text: '~1.2M / 3M',
      fraction: 0.4,
      title: "some sessions don't report usage",
      reached: false,
    });
    expect(tokenMeter({ ...m, tokensUsed: 3_000_000 }).reached).toBe(true);
  });

  it('reads the parallel meter', () => {
    expect(parallelMeter({ ...fleet([]).meters, active: 3, maxParallel: 4 })).toEqual({ text: '3 / 4', fraction: 0.75 });
    expect(parallelMeter({ ...fleet([]).meters, active: 0, maxParallel: 0 }).fraction).toBe(0);
  });
});

describe('stepWhere / afterLabel', () => {
  it('is project · branch, or the project alone without a worktree', () => {
    expect(stepWhere(plan('a'))).toBe('orbit · feat/a');
    expect(stepWhere(plan('a', { worktree: false, branch: undefined }))).toBe('orbit');
  });

  it('names dependencies by their painted number', () => {
    const steps = [step(1, 'a', 'active'), step(2, 'b', 'dropped'), step(3, 'c', 'active'), step(4, 'd', 'queued', { afterKeys: ['r1:1', 'r1:3'] })];
    const cards = fleetCards(fleet(steps), []);
    expect(afterLabel(cards[2], cards)).toBe('after 1 · 2');
  });

  it('is null with no dependency on a painted card', () => {
    const steps = [step(1, 'a', 'dropped'), step(2, 'b', 'queued', { afterKeys: ['r1:1'] })];
    const cards = fleetCards(fleet(steps), []);
    expect(afterLabel(cards[0], cards)).toBeNull();
  });
});

describe('queuedLine', () => {
  it('says which unfinished dependencies it waits on', () => {
    const f = fleet([step(1, 'orbit-api', 'active'), step(2, 'billing', 'active'), step(3, 'e2e', 'queued', { afterKeys: ['r1:1', 'r1:2'] })]);
    expect(queuedLine(f.steps[2], f)).toEqual({ tone: 'waits', text: 'Starts when orbit-api and billing finish' });
  });

  it('says it will not start on its own when a dependency failed, was dropped or is unknown', () => {
    const f = fleet([step(1, 'a', 'failed'), step(2, 'b', 'dropped'), step(3, 'c', 'queued', { afterKeys: ['r1:1', 'r1:2', 'r9:9'] })]);
    expect(queuedLine(f.steps[2], f)).toEqual({ tone: 'blocked', text: "Won't start on its own: a, b and an unknown step did not finish" });
  });

  it('is held by a paused fleet, then by a spent budget', () => {
    const s = step(1, 'a', 'queued');
    expect(queuedLine(s, fleet([s], { paused: true }))).toEqual({ tone: 'held', text: 'Held: fleet paused' });
    expect(queuedLine(s, fleet([s], {}, { tokensUsed: 3_000_000, tokenBudget: 3_000_000 }))).toEqual({ tone: 'held', text: 'Held: budget reached' });
  });

  it('waits for a slot when every dependency is done and the slots are full', () => {
    const done = step(1, 'a', 'done');
    const s = step(2, 'b', 'queued', { afterKeys: ['r1:1'] });
    expect(queuedLine(s, fleet([done, s], {}, { active: 4, maxParallel: 4 }))).toEqual({ tone: 'waits', text: 'Waits for a free slot' });
    expect(queuedLine(s, fleet([done, s], {}, { active: 1, maxParallel: 4 }))).toEqual({ tone: 'waits', text: 'Starting…' });
  });

  it('joins three names with commas', () => {
    const f = fleet([step(1, 'a', 'active'), step(2, 'b', 'queued'), step(3, 'c', 'active'), step(4, 'd', 'queued', { afterKeys: ['r1:1', 'r1:2', 'r1:3'] })]);
    expect(queuedLine(f.steps[3], f).text).toBe('Starts when a, b and c finish');
  });
});

describe('startNowRefusal', () => {
  const meters = fleet([], {}, { maxParallel: 3 }).meters;
  const limit = (l: string): AppError => ({ code: 'ORCH_LIMIT_REACHED', message: 'core words', detail: { limit: l } });

  it('maps ORCH_LIMIT_REACHED onto the inline message', () => {
    expect(startNowRefusal(limit('parallel'), meters)).toBe('All 3 parallel slots are busy');
    expect(startNowRefusal(limit('budget'), meters)).toBe('Token budget reached');
  });

  it("falls back to the core's message", () => {
    expect(startNowRefusal({ code: 'ORCH_STEP_NOT_QUEUED', message: 'not queued' }, meters)).toBe('not queued');
    expect(startNowRefusal(limit('other'), meters)).toBe('core words');
  });
});

describe('watchingLine / needsYouNotices', () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active', { sessionId: 'c2' }),
    step(3, 'c', 'done', { sessionId: 'c3' }),
    step(4, 'd', 'queued'),
    step(5, 'e', 'failed'),
  ]);
  const cards = fleetCards(f, [child('c1', 'running'), child('c2', 'awaiting_input'), child('c3', 'idle')]);

  it('reads live children and done-of-total as two numbers', () => {
    expect(watchingLine(cards)).toBe('Watching 2 sessions · 1 of 5 done');
    expect(watchingLine(fleetCards(fleet([step(1, 'a', 'done')]), []))).toBe('1 of 1 done');
    expect(watchingLine(fleetCards(fleet([step(1, 'a', 'active')]), []))).toBe('Watching 1 session · 0 of 1 done');
    expect(watchingLine([])).toBeNull();
  });

  it('lists each blocked child with its ask', () => {
    expect(needsYouNotices(cards)).toEqual([{ sessionId: 'c2', name: 'b', ask: 'question' }]);
  });
});

describe("a card's live lines", () => {
  it('prints a Bash ask as a prompt, anything else as lead + thing', () => {
    expect(fleetAskBlock('Bash', { lead: 'Wants to run', code: 'git push' })).toBe('$ git push');
    expect(fleetAskBlock('Edit', { lead: 'Wants to edit', code: 'api.ts' })).toBe('Wants to edit api.ts');
    expect(fleetAskBlock('Bash', { lead: 'Wants to run', code: '' })).toBe('Wants to run');
  });

  it('reads the working tree as +a −d · n files, nothing when unknown or clean', () => {
    const d = { fileCount: 7, runningAgentCount: 0, addedLines: 97, deletedLines: 31 };
    expect(fleetDiffLine(d)).toEqual({ added: '+97', deleted: '−31', files: '7 files' });
    expect(fleetDiffLine({ ...d, fileCount: 1, addedLines: 1200 })).toEqual({ added: '+1.2K', deleted: '−31', files: '1 file' });
    expect(fleetDiffLine({ ...d, fileCount: 0 })).toBeNull();
    expect(fleetDiffLine({ ...d, addedLines: null })).toBeNull();
    expect(fleetDiffLine(undefined)).toBeNull();
  });

  it('reads the context as a fraction + figure, nothing without a window', () => {
    expect(fleetContext(child('c', 'running', { contextUsedTokens: 134_000, contextLimitTokens: 1_000_000 }))).toEqual({ fraction: 0.134, label: '134K' });
    expect(fleetContext(child('c', 'running'))).toBeNull();
    expect(fleetContext(null)).toBeNull();
  });
});

describe('the calm fleet row', () => {
  const f = fleet([
    step(1, 'a', 'active', { sessionId: 'c1' }),
    step(2, 'b', 'active', { sessionId: 'c2' }),
    step(3, 'c', 'done', { sessionId: 'c3' }),
    step(4, 'd', 'queued'),
    step(5, 'e', 'failed', { error: { code: 'INTERNAL', message: 'boom' } as AppError }),
  ]);
  const cards = fleetCards(f, [child('c1', 'running'), child('c2', 'awaiting_approval'), child('c3', 'idle', { lastActivityAt: 0 })]);
  const [active, needs, done, queued, failed] = cards;

  it('opens by itself only when the child needs you', () => {
    expect(cards.map((c) => fleetRowOpen(c, new Set()))).toEqual([false, true, false, false, false]);
    expect(fleetRowOpen(active, new Set(['r1:1']))).toBe(true);
  });

  it('says one line per kind', () => {
    expect(fleetAskPreview({ lead: 'Wants to run', code: 'git push' })).toBe('wants to run git push');
    expect(fleetAskPreview({ lead: 'Wants to run', code: '' })).toBe('wants to run');
    expect(fleetRowPreview(active, { activity: 'Edit api.ts' })).toBe('Edit api.ts');
    expect(fleetRowPreview(active, {})).toBe('Working…');
    expect(fleetRowPreview(needs, { ask: 'wants to run git push' })).toBe('wants to run git push');
    expect(fleetRowPreview(needs, {})).toBe('Needs you');
    expect(fleetRowPreview(done, {})).toBe('Finished');
    expect(fleetRowPreview(queued, { queued: 'Waits for a free slot' })).toBe('Waits for a free slot');
    expect(fleetRowPreview(failed, {})).toBe('boom');
  });

  it('labels the time column', () => {
    expect(fleetRowTime(active, 65_000, 5_000)).toBe('01:00');
    expect(fleetRowTime(done, 360_000, undefined)).toMatch(/^done /);
    expect(fleetRowTime(queued, 0, undefined)).toBe('queued');
    expect(fleetRowTime(failed, 0, undefined)).toBe('failed');
  });

  it('joins diff and tokens into the meta line', () => {
    const d = { fileCount: 7, runningAgentCount: 0, addedLines: 97, deletedLines: 31 };
    const c = child('c', 'running', { contextUsedTokens: 134_000, contextLimitTokens: 1_000_000 });
    expect(fleetMetaLine(d, c)).toBe('+97 −31 · 7 files · 134K tokens');
    expect(fleetMetaLine(undefined, c)).toBe('134K tokens');
    expect(fleetMetaLine(undefined, null)).toBe('');
  });

  it('summarises the spawn in one line', () => {
    expect(conductorSummary(cards)).toEqual({ title: 'Spawned 5 sessions', detail: '2 started · 1 queued · 1 done · 1 failed' });
    expect(conductorSummary(cards.slice(3, 4))).toEqual({ title: 'Spawned 1 session', detail: '1 queued' });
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
