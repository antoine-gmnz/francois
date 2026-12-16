import { describe, expect, it } from 'vitest';
import type { FleetStep, FleetStepCohorte, PlanStep } from '../../contract/orchestrator';
import { beginSitting, classify, confirmed, finish, nextAction, sitsAfterApproval, sittingEndLine, sittingHead, sittingRows, startFailed, started, type SittingState } from './cp0-sitting';

const SITE = 'acme.atlassian.net';
const plan = (key: string, name: string, cohorteId?: string): PlanStep => ({
  name,
  task: '',
  projectId: 'p1',
  projectName: 'orbit',
  modelId: '',
  modelLabel: '',
  permissionMode: 'default',
  worktree: true,
  after: [],
  ticket: { ref: { id: key, key, url: '', summary: key, type: 'Story', site: SITE }, root: '/w/orbit', ...(cohorteId && { cohorteId }) },
});
const cohorte = (over: Partial<FleetStepCohorte> = {}): FleetStepCohorte => ({ status: 'validate', phase: null, pr: null, costUsd: 0, holdsSlot: false, hold: 'cp0', ...over });
const step = (i: number, over: Partial<FleetStep> = {}, c: FleetStepCohorte | null = cohorte(), filed = true): FleetStep => ({
  key: `r1:${i}`,
  requestId: 'r1',
  index: i,
  step: plan(`ORB-${i}`, `n${i}`, filed ? `orb-${i}-n${i}` : undefined),
  state: 'queued',
  afterKeys: [],
  ...(c && { cohorte: c }),
  ...over,
});

describe('which ticket the sitting asks (FR-38)', () => {
  it('asks a filed ticket that waits at CP0 in validate, nothing else', () => {
    expect(classify(step(1))).toBe('ask');
    expect(classify(step(1, {}, null, false))).toBe('filing');
    expect(classify(step(1, {}, cohorte({ hold: 'notFiled', status: null }), false))).toBe('filing');
    expect(classify(step(1, {}, cohorte({ hold: 'notFiled', status: null, holdError: { code: 'JIRA_UNREACHABLE', message: 'x' } }), false))).toBe('skip');
    // adopted already in backlog: no CP0 to ask
    expect(classify(step(1, {}, cohorte({ status: 'backlog', hold: undefined })))).toBe('skip');
    // filed, but its projection has not arrived: still being filed, never skipped
    expect(classify(step(1, {}, null))).toBe('filing');
    expect(classify(step(1, {}, cohorte({ status: null, hold: undefined })))).toBe('filing');
    expect(classify(step(1, {}, cohorte({ status: 'discussion' })))).toBe('skip');
    expect(classify(step(1, { state: 'active' }))).toBe('skip');
    expect(classify(step(1, { step: { ...plan('X-1', 'x'), ticket: undefined } }))).toBe('skip');
  });
});

describe('one ticket at a time, in plan order', () => {
  const steps = [step(1), step(2), step(3)];

  it('asks the first, then the next once cohorte said yes (exit 0)', () => {
    let s = beginSitting('o1', 'r1');
    let next = nextAction(s, steps);
    expect(next).toEqual({ kind: 'ask', step: steps[0] });
    s = started(s, 'r1:1', 'c1');
    expect(nextAction(s, steps)).toEqual({ kind: 'busy' });
    s = confirmed(s, { confirmId: 'c1', exitCode: null });
    expect(s.current?.stepKey).toBe('r1:1');
    s = confirmed(s, { confirmId: 'c1', exitCode: 0 });
    expect(s.answered).toEqual(['r1:1']);
    expect(s.current).toBeNull();
    next = nextAction(s, steps);
    expect(next.kind === 'ask' && next.step.key).toBe('r1:2');
  });

  it('Esc on the third keeps the first two and stops: nothing else is asked', () => {
    let s = beginSitting('o1', 'r1');
    s = confirmed(started(s, 'r1:1', 'c1'), { confirmId: 'c1', exitCode: 0 });
    s = confirmed(started(s, 'r1:2', 'c2'), { confirmId: 'c2', exitCode: 0 });
    s = started(s, 'r1:3', 'c3');
    // The strip was closed (Esc, Stop here, the idle timeout): the root has no confirmation any more.
    s = confirmed(s, undefined);
    expect(s.answered).toEqual(['r1:1', 'r1:2']);
    expect(s.ended).toBe('stopped');
    expect(nextAction(s, [...steps, step(4)])).toEqual({ kind: 'idle' });
  });

  it('a refusal (non-zero exit) stops the sitting and keeps cohorte’s output on screen', () => {
    let s = started(beginSitting('o1', 'r1'), 'r1:1', 'c1');
    s = confirmed(s, { confirmId: 'c1', exitCode: 1 });
    expect(s.ended).toBe('refused');
    expect(s.answered).toEqual([]);
  });

  it('another confirmation on the root is not ours: the sitting stops', () => {
    const s = confirmed(started(beginSitting('o1', 'r1'), 'r1:1', 'c1'), { confirmId: 'other', exitCode: null });
    expect(s.ended).toBe('stopped');
  });

  it('a start that fails stops it with the reason; a busy root only waits', () => {
    const s = startFailed(beginSitting('o1', 'r1'), { code: 'COHORTE_CLI_FAILED', message: 'boom' });
    expect(s.ended).toBe('failed');
    expect(s.error).toBe('boom');
    const busy = startFailed(beginSitting('o1', 'r1'), { code: 'COHORTE_CONFIRM_BUSY', message: 'x' });
    expect(busy.ended).toBeNull();
  });

  it('waits while a ticket earlier in the order is still being filed; skips one that failed to file', () => {
    const s = beginSitting('o1', 'r1');
    expect(nextAction(s, [step(1, {}, null, false), step(2)])).toEqual({ kind: 'wait' });
    const failed = step(1, {}, cohorte({ hold: 'notFiled', status: null, holdError: { code: 'INTERNAL', message: 'x' } }), false);
    const next = nextAction(s, [failed, step(2)]);
    expect(next.kind === 'ask' && next.step.key).toBe('r1:2');
  });

  it('waits for the accepted plan’s steps to arrive rather than ending at once', () => {
    expect(nextAction(beginSitting('o1', 'r9'), [step(1)])).toEqual({ kind: 'wait' });
    // filed, not projected yet: waits, never “every ticket is confirmed”
    expect(nextAction(beginSitting('o1', 'r1'), [step(1, {}, null)])).toEqual({ kind: 'wait' });
  });

  it('a sitting with nothing to ask never claims a ticket was confirmed', () => {
    const s = finish(beginSitting('o1', 'r1'));
    expect(sittingEndLine(s, [])).toBe('No ticket of this order waits for its CP0 here.');
  });

  it('is done when every ticket was answered, and asks nothing of another plan', () => {
    let s = beginSitting('o1', 'r1');
    s = confirmed(started(s, 'r1:1', 'c1'), { confirmId: 'c1', exitCode: 0 });
    const other = { ...step(1), key: 'r2:1', requestId: 'r2' };
    expect(nextAction(s, [step(1), other])).toEqual({ kind: 'done' });
  });
});

describe('what the card says (brief 73b)', () => {
  it('one line per ticket: confirmed, now, waits — and the place of the one asked', () => {
    let s: SittingState = beginSitting('o1', 'r1');
    s = confirmed(started(s, 'r1:1', 'c1'), { confirmId: 'c1', exitCode: 0 });
    s = started(s, 'r1:2', 'c2');
    const steps = [step(1), step(2), step(3), step(4, {}, cohorte({ status: 'backlog', hold: undefined }))];
    // the first one's projection may still say cp0 for a moment: it was answered here
    expect(sittingRows(s, steps)).toEqual([
      { stepKey: 'r1:1', key: 'ORB-1', name: 'n1', state: 'confirmed' },
      { stepKey: 'r1:2', key: 'ORB-2', name: 'n2', state: 'now' },
      { stepKey: 'r1:3', key: 'ORB-3', name: 'n3', state: 'waits' },
    ]);
    expect(sittingHead(sittingRows(s, steps))).toBe('2 of 3');
  });
});

describe('no sitting when To Do does not count as validated (FR-39)', () => {
  it('sits after an epic’s order only, and only with the setting on', () => {
    const tickets = [step(1).step];
    expect(sitsAfterApproval(tickets, { todoCountsAsValidated: true })).toBe(true);
    expect(sitsAfterApproval(tickets, null)).toBe(false);
    expect(sitsAfterApproval(tickets, { todoCountsAsValidated: false })).toBe(false);
    expect(sitsAfterApproval([{ ...step(1).step, ticket: undefined }], { todoCountsAsValidated: true })).toBe(false);
  });
});
