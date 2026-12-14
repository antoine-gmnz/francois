import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CohorteDetection, CohorteTicketsData } from '../../contract/cohorte-native-v4';
import { featureState, ticket, ticketRun } from '../features/cohorte/cohorte.testutil';
import { appendBounded, detectedRoots, DISMISSED_MAX, draftKey, MAX_CONFIRM_OUTPUT, PENDING_CONFIRM_MAX, PENDING_CONFIRM_TTL_MS, useCohorteStore } from './cohorteStore';

const ROOT = '/repo/orbit';
const detected: CohorteDetection = { state: 'detected', root: ROOT, cli: { version: '1.0.1', path: '/bin/cohorte' }, supportedRange: '>=1.0.0 <2.0.0' };

const get = () => useCohorteStore.getState();

beforeEach(() => {
  useCohorteStore.setState({ detections: {}, roots: {}, drafts: {}, busy: {}, confirms: {}, pendingConfirm: {}, dismissed: {}, pausePending: {}, menu: null });
});

describe('document events', () => {
  it('detection registers the root', () => {
    get().applyEvent({ type: 'detection', startDir: '/repo/orbit/sub', detection: detected });
    expect(detectedRoots(get())).toEqual([ROOT]);
    expect(get().roots[ROOT]).toBeDefined();
  });

  it('snapshot replaces, then ticket/feature changes patch', () => {
    const s = featureState({ code: 'checkpoint', word: 'cp2' });
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: { 'T-42': s }, provider: 'markdown' });
    expect(get().roots[ROOT].loaded).toBe(true);
    get().applyEvent({ type: 'ticket.changed', root: ROOT, ticket: ticket({ title: 'x' }) });
    get().applyEvent({ type: 'ticket.changed', root: ROOT, ticket: ticket({ id: 'T-43' }) });
    expect(get().roots[ROOT].tickets.map((t) => t.title)).toEqual(['x', 'Add dark mode']);
    get().applyEvent({ type: 'feature.changed', root: ROOT, state: featureState({ code: 'none' }), previousWaiting: 'checkpoint' });
    expect(get().roots[ROOT].features['T-42'].waiting.code).toBe('none');
  });

  it('ticket.removed drops the ticket and its feature', () => {
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: { 'T-42': featureState() }, provider: 'markdown' });
    get().applyEvent({ type: 'ticket.removed', root: ROOT, ticketId: 'T-42' });
    expect(get().roots[ROOT].tickets).toEqual([]);
    expect(get().roots[ROOT].features).toEqual({});
  });

  it('a poll error is kept until a document lands', () => {
    get().applyEvent({ type: 'poll.error', root: ROOT, error: { code: 'COHORTE_CLI_TIMEOUT', message: 'slow' }, retryInMs: 6000 });
    expect(get().roots[ROOT].pollError).toMatchObject({ code: 'COHORTE_CLI_TIMEOUT', retryInMs: 6000 });
    get().applyEvent({ type: 'ticket.changed', root: ROOT, ticket: ticket() });
    expect(get().roots[ROOT].pollError).toBeNull();
  });

  it('a late tickets read never overwrites a snapshot event', () => {
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket({ title: 'new' })], features: {}, provider: 'markdown' });
    get().hydrate(ROOT, { tickets: [ticket({ title: 'old' })], features: {}, runs: [], provider: null });
    expect(get().roots[ROOT].tickets[0].title).toBe('new');
  });

  it('keeps health and metrics per root', () => {
    get().applyEvent({ type: 'health.changed', root: ROOT, health: { checks: [], summary: { ok: 1, warn: 0, bad: 0, skip: 0 }, polledAt: 1 } });
    get().setMetrics(ROOT, { days: 30, costUsd: 12, byCommand: [] });
    expect(get().roots[ROOT].health?.summary.ok).toBe(1);
    expect(get().roots[ROOT].metrics?.costUsd).toBe(12);
  });
});

describe('drafts and busy', () => {
  it('drafts are keyed by root+ticket and cleared by an empty text', () => {
    const k = draftKey(ROOT, 'T-42');
    get().setDraft(k, 'hello');
    expect(get().drafts[k]).toBe('hello');
    get().setDraft(k, '');
    expect(k in get().drafts).toBe(false);
  });

  it('busy toggles per key', () => {
    get().setBusy('a', true);
    expect(get().busy.a).toBe(true);
    get().setBusy('a', false);
    expect(get().busy).toEqual({});
  });
});

describe('confirmation output', () => {
  const start = (id = 'c1') => get().beginConfirm({ confirmId: id, root: ROOT, ticket: 'T-42', decision: { kind: 'merge', ticket: 'T-42' }, command: 'cohorte merge T-42', startedAt: 1 });

  it('appends chunks to the open confirmation and records the exit', () => {
    start();
    get().applyEvent({ type: 'confirm.output', confirmId: 'c1', chunk: 'Merge? ' });
    get().applyEvent({ type: 'confirm.output', confirmId: 'c1', chunk: '(yes/no)' });
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c1', exitCode: 0 });
    expect(get().confirms[ROOT]).toMatchObject({ output: 'Merge? (yes/no)', exitCode: 0, submitted: false });
  });

  it('a confirmed reframe spends the reply draft it carried; a declined one keeps it', () => {
    const k = draftKey(ROOT, 'T-42');
    const reframe = (id: string) =>
      get().beginConfirm({ confirmId: id, root: ROOT, ticket: 'T-42', decision: { kind: 'cp2-reframe', ticket: 'T-42', note: 'narrow it' }, command: 'x', startedAt: 1 });
    get().setDraft(k, 'narrow it');
    reframe('r1');
    get().applyEvent({ type: 'confirm.exited', confirmId: 'r1', exitCode: 1 });
    expect(get().drafts[k]).toBe('narrow it');
    get().closeConfirm(ROOT);
    reframe('r2');
    get().applyEvent({ type: 'confirm.exited', confirmId: 'r2', exitCode: 0 });
    expect(k in get().drafts).toBe(false);
  });

  it('a confirmed decision without words leaves the draft alone', () => {
    const k = draftKey(ROOT, 'T-42');
    get().setDraft(k, 'keep');
    start();
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c1', exitCode: 0 });
    expect(get().drafts[k]).toBe('keep');
  });

  it('buffers output that arrives before the start call resolved', () => {
    get().applyEvent({ type: 'confirm.output', confirmId: 'c2', chunk: 'early ' });
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c2', exitCode: 1 });
    start('c2');
    expect(get().confirms[ROOT]).toMatchObject({ output: 'early ', exitCode: 1 });
    expect(get().pendingConfirm.c2).toBeUndefined();
  });

  describe('the early-event buffer is bounded and short-lived', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps at most PENDING_CONFIRM_MAX ids, dropping the oldest', () => {
      vi.useFakeTimers();
      for (let i = 0; i <= PENDING_CONFIRM_MAX; i += 1) {
        vi.setSystemTime(1_000 + i);
        get().applyEvent({ type: 'confirm.output', confirmId: `p${i}`, chunk: 'x' });
      }
      const ids = Object.keys(get().pendingConfirm);
      expect(ids).toHaveLength(PENDING_CONFIRM_MAX);
      expect(ids).not.toContain('p0');
      expect(ids).toContain(`p${PENDING_CONFIRM_MAX}`);
    });

    it('forgets an id whose start never resolved once it is older than the TTL', () => {
      vi.useFakeTimers();
      vi.setSystemTime(10_000);
      get().applyEvent({ type: 'confirm.output', confirmId: 'stale', chunk: 'old' });
      vi.setSystemTime(10_000 + PENDING_CONFIRM_TTL_MS + 1);
      get().applyEvent({ type: 'confirm.output', confirmId: 'fresh', chunk: 'new' });
      expect(Object.keys(get().pendingConfirm)).toEqual(['fresh']);
    });

    it('still replays the buffer of an id when its start resolves late — ids are unique', () => {
      vi.useFakeTimers();
      vi.setSystemTime(10_000);
      get().applyEvent({ type: 'confirm.output', confirmId: 'c3', chunk: 'refused' });
      vi.setSystemTime(10_000 + PENDING_CONFIRM_TTL_MS + 1);
      get().applyEvent({ type: 'confirm.exited', confirmId: 'c3', exitCode: 1 });
      start('c3');
      expect(get().confirms[ROOT]).toMatchObject({ output: 'refused', exitCode: 1 });
      expect(get().pendingConfirm).toEqual({});
    });
  });

  it('ignores the late events of a closed confirmation', () => {
    start();
    get().closeConfirm(ROOT);
    get().applyEvent({ type: 'confirm.output', confirmId: 'c1', chunk: 'late' });
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c1', exitCode: 137 });
    expect(get().confirms).toEqual({});
    expect(get().pendingConfirm).toEqual({});
  });

  it('keeps only the last DISMISSED_MAX closed ids, newest still honoured', () => {
    for (let i = 0; i < DISMISSED_MAX + 5; i++) {
      start(`c${i}`);
      get().closeConfirm(ROOT);
    }
    expect(Object.keys(get().dismissed)).toHaveLength(DISMISSED_MAX);
    expect(get().dismissed['c0']).toBeUndefined();
    const last = `c${DISMISSED_MAX + 4}`;
    get().applyEvent({ type: 'confirm.output', confirmId: last, chunk: 'late' });
    expect(get().pendingConfirm).toEqual({});
  });

  it('marks the first typed submission', () => {
    start();
    get().markSubmitted(ROOT);
    expect(get().confirms[ROOT].submitted).toBe(true);
  });

  it('caps the kept output at its tail', () => {
    const out = appendBounded('x'.repeat(MAX_CONFIRM_OUTPUT), 'END');
    expect(out).toHaveLength(MAX_CONFIRM_OUTPUT);
    expect(out.endsWith('END')).toBe(true);
  });
});

describe('actions menu', () => {
  it('opens for a context and closes', () => {
    get().openMenu({ cwd: '/repo/orbit', root: ROOT });
    expect(get().menu).toEqual({ cwd: '/repo/orbit', root: ROOT });
    get().closeMenu();
    expect(get().menu).toBeNull();
  });
});

describe('pending pause (cohorte-drive-control)', () => {
  const running = featureState({ code: 'none', word: 'autopilot' }, { phase: 'autopilot' }, { controls: true });
  const key = draftKey(ROOT, 'T-42');

  it('is remembered per root+ticket, in memory only', () => {
    get().setPausePending(ROOT, 'T-42', true);
    expect(get().pausePending[key]).toBe(true);
    get().setPausePending(ROOT, 'T-42', false);
    expect(get().pausePending).toEqual({});
  });

  it('survives polls while the feature stays in autopilot', () => {
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: { 'T-42': running }, provider: 'markdown' });
    get().setPausePending(ROOT, 'T-42', true);
    get().applyEvent({ type: 'feature.changed', root: ROOT, state: { ...running, polledAt: 9 }, previousWaiting: 'none' });
    expect(get().pausePending[key]).toBe(true);
  });

  it('is cleared when the feature leaves autopilot (the pause applied, or anything else)', () => {
    get().setPausePending(ROOT, 'T-42', true);
    const cp2 = featureState({ code: 'checkpoint', word: 'cp2' }, { phase: 'cp2', checkpoint: { kind: 'cp2', reason: 'paused', openedAt: 'x' } }, { controls: true });
    get().applyEvent({ type: 'feature.changed', root: ROOT, state: cp2, previousWaiting: 'none' });
    expect(get().pausePending).toEqual({});
  });

  it('is cleared by a snapshot that no longer shows the feature in autopilot, and by ticket.removed', () => {
    get().setPausePending(ROOT, 'T-42', true);
    get().setPausePending(ROOT, 'T-43', true);
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: { 'T-42': running }, provider: 'markdown' });
    expect(Object.keys(get().pausePending)).toEqual([key]);
    get().applyEvent({ type: 'ticket.removed', root: ROOT, ticketId: 'T-42' });
    expect(get().pausePending).toEqual({});
  });

  it('only touches its own root', () => {
    get().setPausePending('/other', 'T-42', true);
    get().applyEvent({ type: 'feature.changed', root: ROOT, state: featureState({ code: 'none' }, { phase: 'done' }), previousWaiting: 'none' });
    expect(get().pausePending[draftKey('/other', 'T-42')]).toBe(true);
  });
});

describe('runs and provider (cohorte-run)', () => {
  const data = (over: Partial<CohorteTicketsData> = {}): CohorteTicketsData => ({ tickets: [], features: {}, runs: [], provider: null, ...over });
  it('keeps the runs of each root, whole list by whole list', () => {
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [], features: {}, provider: 'jira' });
    get().applyEvent({ type: 'runs.changed', root: ROOT, runs: [ticketRun()] });
    expect(get().roots[ROOT]).toMatchObject({ provider: 'jira', runs: [{ key: 'billing' }] });
    get().applyEvent({ type: 'runs.changed', root: ROOT, runs: [] });
    expect(get().roots[ROOT].runs).toEqual([]);
  });
  it('a late read fills the runs a snapshot does not carry, and never replaces newer ones', () => {
    get().applyEvent({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: {}, provider: 'markdown' });
    get().hydrate(ROOT, data({ runs: [ticketRun()] }));
    expect(get().roots[ROOT].runs).toHaveLength(1);
    expect(get().roots[ROOT].tickets).toHaveLength(1);
    get().hydrate(ROOT, data({ runs: [ticketRun({ key: 'old' })] }));
    expect(get().roots[ROOT].runs[0].key).toBe('billing');
  });
});
