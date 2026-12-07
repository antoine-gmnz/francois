// cohorte-native-v4 FR-39 — the demo build's fake Cohorte project: one ticket per
// waiting kind, shaped by the contract (the CLI documents the core parses are
// pinned separately by its own fixtures). Pure data, nothing at module scope that
// runs — see the note in demo.ts about Rollup keeping module-scope calls.

import type {
  CohorteDetection,
  CohorteFeatureState,
  CohorteHealth,
  CohorteMetrics,
  CohorteTicket,
  CohorteTicketsData,
  CohorteWaiting,
} from '../../contract/cohorte-native-v4';

export const DEMO_COHORTE_ROOT = '~/code/orbit';
// A literal, not Date.parse(): a module-scope call is kept by Rollup (see demo.ts) and would anchor this file.
const T = 1_796_292_000_000; // 2026-12-03T10:00:00Z
const iso = (minutesAgo: number) => new Date(T - minutesAgo * 60_000).toISOString();

export function demoCohorteDetection(startDir: string): CohorteDetection {
  const inside = startDir === DEMO_COHORTE_ROOT || startDir.startsWith(`${DEMO_COHORTE_ROOT}/`) || startDir.startsWith(`${DEMO_COHORTE_ROOT}-`);
  return inside
    ? { state: 'detected', root: DEMO_COHORTE_ROOT, viaWorktree: startDir !== DEMO_COHORTE_ROOT, cli: { version: '4.2.0', path: '/usr/local/bin/cohorte' }, supportedRange: '>=4.2.0 <5.0.0' }
    : { state: 'not-detected', supportedRange: '>=4.2.0 <5.0.0' };
}

function ticket(id: string, title: string, status: CohorteTicket['status'], over: Partial<CohorteTicket> = {}): CohorteTicket {
  return { id, title, type: 'feature', status, priority: 'medium', size: 'M', requester: 'ana', need: title, criteria: [], parent: null, pr: null, updated: iso(5), ...over };
}

function feature(id: string, title: string, phase: string, waiting: Partial<CohorteWaiting>, over: Partial<CohorteFeatureState['feature']> = {}): CohorteFeatureState {
  return {
    feature: { id, ticketId: id, title, phase, checkpoint: null, worktree: null, branch: `feat/${id.toLowerCase()}`, pr: null, rounds: 1, costUsd: 1.84, error: null, warning: null, updatedAt: iso(2), ...over },
    waiting: { code: 'none', word: '', reason: null, ...waiting },
    drive: null,
    accountId: 'default',
    polledAt: T,
  };
}

const cp = (kind: 'cp0' | 'cp1' | 'cp2' | 'cp3' | 'cp4', reason: string) => ({ kind, reason, openedAt: iso(3) });

export function demoCohorteData(): CohorteTicketsData {
  const features: Record<string, CohorteFeatureState> = {
    'T-41': feature('T-41', 'Retry failed webhooks', 'framing', { code: 'lead', word: 'lead', reason: 'Should retries back off per endpoint or globally?' }),
    'T-42': {
      ...feature('T-42', 'Rate-limit the public API', 'checkpoint', { code: 'question', word: 'question', reason: 'The lead needs two decisions before it freezes the plan.', questions: ['Which store backs the counters: Redis or Postgres?', { question: 'Should 429s carry a Retry-After header?' }] }, { checkpoint: cp('cp2', 'Open questions'), worktree: '~/code/orbit-rate-limit' }),
      drive: { pid: 4121, log: '/tmp/cohorte/T-42.log', running: false, tail: ['framing: reading the spec', 'autopilot: build round 1', 'autopilot: parked a question for you'] },
    },
    'T-43': feature('T-43', 'Audit log export', 'checkpoint', { code: 'checkpoint', word: 'cp1', reason: 'Frame is ready for your approval.' }, { checkpoint: cp('cp1', 'Frame is ready for your approval.') }),
    'T-44': feature('T-44', 'Dark mode for the dashboard', 'pr', { code: 'person', word: 'cp3', reason: 'Reviewed and verified — ready to ship.' }, { checkpoint: cp('cp3', 'Reviewed and verified — ready to ship.'), pr: 'https://github.com/acme/orbit/pull/812' }),
    'T-45': feature('T-45', 'Migrate sessions to Postgres', 'building', { code: 'elsewhere', word: 'elsewhere', reason: null, driver: { by: 'ui', pid: 812 } }),
    'T-46': feature('T-46', 'SSO login', 'failed', { code: 'error', word: 'failed', reason: 'Verification failed: 3 tests red.' }, { error: 'Verification failed: 3 tests red.' }),
    'T-48': feature('T-48', 'Billing page', 'closing', { code: 'person', word: 'cp4', reason: 'Merged — does it do what you asked?' }, { checkpoint: cp('cp4', 'Merged — does it do what you asked?') }),
    'T-49': feature('T-49', 'Webhook signing', 'merging', { code: 'person', word: 'merge', reason: 'CI is green.' }),
  };
  const tickets: CohorteTicket[] = [
    ticket('T-40', 'Idea: usage digest e-mail', 'validate', { priority: 'low' }),
    ticket('T-47', 'Slow-query dashboard', 'backlog', { priority: 'high', type: 'tech' }),
    ticket('T-41', 'Retry failed webhooks', 'framing'),
    ticket('T-42', 'Rate-limit the public API', 'checkpoint', { priority: 'high' }),
    ticket('T-43', 'Audit log export', 'checkpoint'),
    ticket('T-44', 'Dark mode for the dashboard', 'pr', { pr: 'https://github.com/acme/orbit/pull/812' }),
    ticket('T-45', 'Migrate sessions to Postgres', 'building', { type: 'tech' }),
    ticket('T-46', 'SSO login', 'building', { type: 'bug' }),
    ticket('T-48', 'Billing page', 'acceptance'),
    ticket('T-49', 'Webhook signing', 'pr'),
    ticket('T-30', 'Healthcheck endpoint', 'done'),
  ];
  return { tickets, features };
}

export function demoCohorteHealth(): CohorteHealth {
  return {
    checks: [
      { id: 'cli', label: 'cohorte CLI', status: 'ok', detail: '4.2.0' },
      { id: 'pipeline', label: 'PIPELINE.md', status: 'ok', detail: 'present' },
      { id: 'hooks', label: 'Guard hook', status: 'warn', detail: 'python3 not found on PATH', fix: 'brew install python3' },
      { id: 'gh', label: 'GitHub CLI', status: 'warn', detail: 'not authenticated', fix: 'gh auth login' },
    ],
    summary: { ok: 11, warn: 2, bad: 0, skip: 1 },
    polledAt: T,
  };
}

export function demoCohorteMetrics(): CohorteMetrics {
  return {
    days: 30,
    costUsd: 48.27,
    byCommand: [
      { command: 'autopilot', runs: 14, costUsd: 36.1, minutes: 410 },
      { command: 'lead', runs: 9, costUsd: 12.17, minutes: 96 },
    ],
  };
}
