// jira-epic-cohorte FR-41 – FR-44, brief §74 — the words of an epic's fleet cards.

import { describe, expect, it } from 'vitest';
import type { CohorteRun } from '../../../contract/cohorte-native-v4';
import type { TicketHold } from '../../../contract/orchestrator';
import { epicFleet, ticketStep } from '../../lib/fleet-ticket.testutil';
import { featureState } from '../cohorte/cohorte.testutil';
import {
  cohorteLine,
  costLimitWords,
  costMeter,
  cp0Body,
  cp0ClickError,
  mergedLine,
  mergedWords,
  pauseLine,
  startedWithoutLine,
  stepCostLimit,
  ticketFailure,
  ticketHoldLine,
  ticketRefusal,
  ticketSteps,
  ticketTitle,
  ticketWants,
  unmergedAsk,
  unmergedDeps,
} from './ticket-card-view';

const HOUR = 3_600_000;

describe('ticket card head and line (FR-41)', () => {
  it('names the ticket by its key and short name', () => {
    expect(ticketTitle(ticketStep(5, 'active', { name: 'backoff-cap' }))).toBe('ORB-405 · backoff-cap');
  });

  it('says where cohorte is, checkpoint first, then the phase, then the status', () => {
    const step = ticketStep(1, 'active', { cohorte: { phase: 'autopilot' } });
    expect(cohorteLine(step, featureState({}, { phase: 'autopilot', rounds: 1 })).text).toBe('cohorte · autopilot · review round 1');
    expect(cohorteLine(step, featureState({}, { phase: 'framing' })).text).toBe('cohorte · the lead is framing');
    expect(cohorteLine(step, featureState({ code: 'checkpoint' }, { checkpoint: { kind: 'cp1', reason: null, openedAt: '' } })).text).toBe('cohorte · CP1');
    expect(cohorteLine(step, undefined).text).toBe('cohorte · autopilot');
    expect(cohorteLine(ticketStep(1, 'active', { cohorte: { phase: 'weird' } }), undefined).text).toBe('cohorte · weird');
    expect(cohorteLine(ticketStep(1, 'active', { cohorte: { status: 'backlog' } }), undefined).text).toBe('cohorte · backlog');
  });

  it('adds how far behind main the branch is, muted, only when it is', () => {
    expect(cohorteLine(ticketStep(1, 'active', { cohorte: { behind: 3 } }), undefined).behind).toBe('· 3 behind main');
    expect(cohorteLine(ticketStep(1, 'active', { cohorte: { behind: 0 } }), undefined).behind).toBeNull();
  });
});

describe('ticketSteps (FR-41)', () => {
  it('shows the last two finished stages and the one in progress', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
    const stage = (s: string, status: string, from: number, to: number | null) => ({ stage: s, model: null, status, costUsd: null, startedAt: at(from), endedAt: to === null ? null : at(to), note: null });
    const f = featureState({}, { phase: 'autopilot', stages: [stage('learn', 'done', 1, 2), stage('build', 'done', 2, 3), stage('review', 'done', 3, 4), stage('fix', 'running', 4, null)] });
    const s = ticketSteps(f, null);
    expect(s.settled.map((r) => [r.verb, r.figure])).toEqual([
      ['Build', '1 h 00'],
      ['Review', '1 h 00'],
    ]);
    expect(s.live?.verb).toBe('Fix');
  });

  it("reads the lead's run while it frames", () => {
    const run = { id: 'r', command: 'lead', model: null, status: 'running', startedAt: null, endedAt: null, dropped: 0, entries: [
      { kind: 'tool', at: 1, name: 'Read', summary: 'a.ts' },
      { kind: 'text', at: 2, text: 'hm' },
      { kind: 'tool', at: 3, name: 'Grep', summary: 'retry' },
      { kind: 'tool', at: 4, name: 'Write', summary: 'plan.md' },
    ] } as CohorteRun;
    const s = ticketSteps(featureState({}, { phase: 'framing' }), run);
    expect(s.settled.map((r) => r.verb)).toEqual(['Read', 'Grep']);
    expect(s.live).toEqual({ verb: 'Write', target: 'plan.md' });
  });
});

describe('needs you (74a)', () => {
  it('says what each checkpoint wants', () => {
    expect(['cp0', 'lead', 'cp1', 'cp2', 'cp3', 'merge'].map((k) => ticketWants(k, false))).toEqual([
      'waits for your yes',
      'asks you a question',
      'wants its plan approved',
      'asks you a question',
      'is ready to ship',
      'is ready to merge',
    ]);
    expect(ticketWants('cp2', true)).toBe('needs an answer at a terminal');
  });

  it("writes the CP0 body from the merged dependency and the free slot", () => {
    const dep = ticketStep(8, 'done', { key: 'ORB-398' });
    const step = ticketStep(2, 'queued', { after: [8], cohorte: { hold: 'cp0' } });
    expect(cp0Body(step, epicFleet([dep, step], { active: 1 }))).toBe('ORB-398 is merged and a slot is free. cohorte takes this ticket once you confirm it.');
  });
});

describe('queued (74b): one line per hold', () => {
  const fleetWith = (hold: TicketHold, holdError?: { code: string; message: string; detail?: unknown }) =>
    ticketHoldLine(ticketStep(1, 'queued', { cohorte: { hold, holdError: holdError as never } }), epicFleet([]), 'Work');

  it('has a card for every hold', () => {
    expect(fleetWith('cp0')).toMatchObject({ text: 'Waits for your yes (CP0).', tone: 'attention', action: 'backlog' });
    expect(fleetWith('notFiled', { code: 'JIRA_UNREACHABLE', message: 'Jira did not answer.' })).toMatchObject({ text: 'Not filed in cohorte: Jira did not answer.', tone: 'danger', action: 'tryAgain' });
    expect(fleetWith('fetchFailed', { code: 'INTERNAL', message: 'could not resolve host' }).text).toBe('Not taken: git fetch origin failed, could not resolve host. It would start from an old main.');
    expect(fleetWith('cohorteUnavailable', { code: 'COHORTE_CLI_MISSING', message: '' })).toMatchObject({ text: 'Held: cohorte is not on the PATH of this machine.', tone: 'muted', settings: true });
    expect(fleetWith('cohorteUnavailable', { code: 'COHORTE_CLI_INCOMPATIBLE', message: '', detail: { version: '4.1.0' } }).text).toBe('Held: cohorte 4.1.0 is installed, it takes 4.2 or later.');
    expect(fleetWith('cohorteMissing').text).toBe("Held: not in cohorte's list. It was filed with the Claude account Work.");
    expect(fleetWith('takeFailed', { code: 'COHORTE_CLI_FAILED', message: 'error: dirty tree\nmore' })).toMatchObject({ text: 'Not taken: cohorte answered "error: dirty tree".', tone: 'danger' });
  });

  it('then a dependency that failed, the pause, the cost limit and the slots', () => {
    const failed = ticketStep(8, 'failed', { key: 'ORB-398' });
    const blocked = ticketStep(2, 'queued', { after: [8] });
    expect(ticketHoldLine(blocked, epicFleet([failed, blocked]))).toMatchObject({ text: "Won't start on its own: ORB-398 did not finish", tone: 'danger', action: 'startNow' });
    const free = ticketStep(3, 'queued');
    expect(ticketHoldLine(free, epicFleet([free], {}, true)).text).toBe('Held: fleet paused');
    expect(ticketHoldLine(free, epicFleet([free], { costUsd: 40.1, costBudgetUsd: 40 })).text).toBe('Held: cost limit reached, $40.10 of $40');
    expect(ticketHoldLine(free, epicFleet([free], { active: 2, maxParallel: 2 })).text).toBe('Waits for a free slot');
    const running = ticketStep(9, 'active');
    const waits = ticketStep(4, 'queued', { after: [9] });
    expect(ticketHoldLine(waits, epicFleet([running, waits])).text).toBeNull();
  });
});

describe('Start now on an unmerged dependency (FR-43)', () => {
  const dep = ticketStep(8, 'active', { key: 'ORB-398' });
  const step = ticketStep(2, 'queued', { after: [8], ticket: { startedWithout: ['r1:8'] } });

  it('names what is not merged and what it means', () => {
    expect(unmergedDeps(step, epicFleet([dep, step]))).toEqual(['ORB-398']);
    expect(unmergedAsk(['ORB-398'])).toBe('ORB-398 is not merged. Started now, this ticket is built without its changes.');
  });

  it('keeps saying it on the card', () => {
    expect(startedWithoutLine(step, epicFleet([dep, step]))).toBe('Started without ORB-398: its changes are not in this branch.');
    expect(startedWithoutLine(ticketStep(3, 'active'), epicFleet([]))).toBeNull();
  });

  it('a second Start now while the first runs is said plainly', () => {
    const meters = epicFleet([], {}).meters;
    expect(ticketRefusal({ code: 'ORCH_STEP_NOT_QUEUED', message: 'step r:2 is not queued' }, meters)).toEqual({ kind: 'line', text: 'Already starting.' });
  });

  it("turns the core's refusals into the card's lines", () => {
    const meters = epicFleet([], { costUsd: 41, costBudgetUsd: 40 }).meters;
    expect(ticketRefusal({ code: 'ORCH_STEP_HELD', message: 'x', detail: { hold: 'unmergedDependency' } }, meters)).toEqual({ kind: 'unmerged' });
    expect(ticketRefusal({ code: 'ORCH_LIMIT_REACHED', message: 'x', detail: { limit: 'parallel' } }, meters)).toEqual({ kind: 'line', text: 'Waits for a free slot' });
    expect(ticketRefusal({ code: 'ORCH_LIMIT_REACHED', message: 'x', detail: { limit: 'cost' } }, meters)).toEqual({ kind: 'line', text: 'Held: cost limit reached, $41.00 of $40' });
  });
});

describe('failed (74b, FR-43a)', () => {
  it('offers Retry on a feature at phase failed only', () => {
    expect(ticketFailure(ticketStep(1, 'failed'), featureState({ code: 'error' }, { phase: 'failed', error: 'build broke' }))).toEqual({ line: 'build broke', retry: true });
    expect(ticketFailure(ticketStep(1, 'failed'), featureState({}, { phase: 'abandoned' }))).toEqual({ line: 'Abandoned in cohorte, its branch is kept', retry: false });
    expect(ticketFailure(ticketStep(1, 'failed', { cohorte: { status: 'rejected' } }), undefined)).toEqual({ line: 'Rejected in cohorte', retry: false });
  });
});

describe('merged (FR-41)', () => {
  it('reads merged, with when', () => {
    expect(mergedWords(ticketStep(1, 'done', { endedAt: 0 }), 26 * HOUR)).toBe('merged 1d');
  });

  it('says when cohorte was cut while closing, and that CP4 holds nothing', () => {
    expect(mergedLine(ticketStep(1, 'done'), featureState({ code: 'checkpoint' }, { checkpoint: { kind: 'cp2', reason: null, openedAt: '' } }))).toEqual({ text: 'Merged. cohorte was interrupted while closing it', problem: true });
    expect(mergedLine(ticketStep(1, 'done'), featureState({ code: 'person' }, { phase: 'closing', checkpoint: { kind: 'cp4', reason: null, openedAt: '' } })).text).toBe('cohorte · CP4 · waiting on its acceptance');
  });
});

describe('strip (FR-44) and pause (74d)', () => {
  it('shows Cost, with the limit and a bar only when there is one', () => {
    expect(costMeter(epicFleet([], { costUsd: 14.2 }).meters)).toEqual({ text: '$14.20', fraction: null, reached: false });
    expect(costMeter(epicFleet([], { costUsd: 20, costBudgetUsd: 40 }).meters)).toEqual({ text: '$20.00 / $40', fraction: 0.5, reached: false });
  });

  it('says why a drive cannot be paused', () => {
    expect(pauseLine({ status: null, phase: 'autopilot', pr: null, costUsd: 0, holdsSlot: true, pause: 'unsupported' })).toBe("Can't be paused: cohorte 4.2 has no pause. It goes on until it needs you.");
    expect(pauseLine({ status: null, phase: 'framing', pr: null, costUsd: 0, holdsSlot: true, pause: 'notPausable' })).toBe("Can't be paused: the lead is framing. It stops at its plan, for your approval.");
    expect(pauseLine(undefined)).toBeNull();
  });
});

describe('the cost stepper of Limits', () => {
  it('walks its ladder, from off and back to off', () => {
    expect(stepCostLimit(undefined, 1)).toBe(5);
    expect(stepCostLimit(undefined, -1)).toBeUndefined();
    expect(stepCostLimit(5, -1)).toBeUndefined();
    expect(stepCostLimit(40, 1)).toBe(60);
    expect(stepCostLimit(45, -1)).toBe(40);
    expect(stepCostLimit(10_000, 1)).toBe(10_000);
    expect(costLimitWords(undefined)).toBe('off');
    expect(costLimitWords(40)).toBe('$40');
  });
});

describe('a PR closed without a merge (FR-48, shown only)', () => {
  it('says so on the line', () => {
    const step = ticketStep(1, 'active', { cohorte: { phase: 'pr', pr: { number: 9, url: 'u', state: 'CLOSED', checks: null } } });
    expect(cohorteLine(step, undefined).text).toBe('cohorte · PR #9 closed without a merge');
  });

  it('says so before an open checkpoint', () => {
    const step = ticketStep(1, 'active', { cohorte: { phase: 'pr', pr: { number: 9, url: 'u', state: 'CLOSED', checks: null } } });
    const feature = featureState({ code: 'person' }, { phase: 'merging', checkpoint: { kind: 'cp3', reason: null, openedAt: '' } });
    expect(cohorteLine(step, feature).text).toBe('cohorte · PR #9 closed without a merge');
  });
});

describe('a click on Move to backlog… that fails (FR-40)', () => {
  it('shows the failure, never the busy refusal', () => {
    expect(cp0ClickError(null)).toBeNull();
    expect(cp0ClickError({ code: 'COHORTE_CONFIRM_BUSY', message: 'busy' })).toBeNull();
    expect(cp0ClickError({ code: 'INTERNAL', message: 'Could not reach the core.' })).toBe('Could not reach the core.');
  });
});
