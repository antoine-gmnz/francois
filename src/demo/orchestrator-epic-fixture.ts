// Demo orchestrator D — `oauth-retries`, conducting the Jira epic ORB-400 through cohorte (Figma 74
// 449:47612, 74a 457:51824, 74b 457:52179; jira-epic-cohorte FR-41 – FR-45): one ticket merged with
// cohorte at CP4, one ready to merge, one in its autopilot three commits behind main, one the lead
// frames, one queued on a merge, one failed (Retry), one held by its CP0 alone (needs you), one whose
// fetch failed.
//
// Same rules as orchestrator-fixtures.ts: no call at module scope.

import type { CohorteFeatureState } from '../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../contract/common';
import type { FleetState, FleetStep, FleetStepCohorte } from '../../contract/orchestrator';
import { DEMO_COHORTE_ROOT } from './cohorte-fixtures';
import { OPUS, PROJECT_ORBIT, SONNET, T0 } from './fixtures';

const MIN = 60_000;
const HOUR = 60 * MIN;

export const ORCH_EPIC = 'sess-orch-epic';
const REQUEST = '74e1c0a0-0400-4b12-8c1d-1a49ef1ee740';
const AGE = 52 * HOUR;

interface Row {
  key: string;
  name: string;
  summary: string;
  state: FleetStep['state'];
  after?: number[];
  host?: SessionMeta['status'];
  cohorte?: Partial<FleetStepCohorte>;
  endedAt?: number;
  error?: string;
}

const rows = (): Row[] => [
  { key: 'ORB-412', name: 'oauth-state-retry', summary: 'Keep the OAuth state across a retry', state: 'done', host: 'idle', endedAt: T0 - 26 * HOUR, cohorte: { phase: 'closing', costUsd: 4.1 } },
  { key: 'ORB-398', name: 'max-attempts', summary: 'Honour config.retry.maxAttempts in the worker', state: 'active', host: 'idle', cohorte: { phase: 'merging', costUsd: 5.6, pr: { number: 236, url: 'https://github.com/acme/orbit/pull/236', state: 'OPEN', checks: null } } },
  { key: 'ORB-405', name: 'backoff-cap', summary: 'Cap the exponential backoff', state: 'active', host: 'running', after: [1], cohorte: { phase: 'autopilot', costUsd: 3.1, holdsSlot: true, behind: 3 } },
  { key: 'ORB-416', name: 'admin-retry-count', summary: 'Show the retry count in the admin', state: 'active', after: [1], cohorte: { phase: 'framing', costUsd: 0.6, holdsSlot: true, pause: 'notPausable' } },
  { key: 'ORB-417', name: 'exhausted-alert', summary: 'Alert when retries are exhausted', state: 'queued', after: [2] },
  { key: 'ORB-420', name: 'retry-docs', summary: 'Document the retry settings', state: 'failed', cohorte: { phase: 'failed', costUsd: 0.8 }, error: 'npm test failed: 2 suites' },
  { key: 'ORB-421', name: 'retry-metrics', summary: 'Count the retries per route', state: 'queued', after: [1], cohorte: { status: 'validate', hold: 'cp0' } },
  { key: 'ORB-422', name: 'jitter', summary: 'Add jitter to the backoff', state: 'queued', cohorte: { status: 'backlog', hold: 'fetchFailed', holdError: { code: 'INTERNAL', message: 'could not resolve host github.com' } } },
];

const idOf = (index: number) => `sess-epic-${index}`;
const cohorteIdOf = (row: Row) => `${row.key}-${row.name}`;

export function epicSessions(base: Omit<SessionMeta, 'id' | 'name' | 'cwd' | 'status'>): SessionMeta[] {
  const hosts = rows().flatMap((row, i): SessionMeta[] =>
    row.host
      ? [
          {
            ...base,
            id: idOf(i + 1),
            name: row.name,
            cwd: `${DEMO_COHORTE_ROOT}-worktrees/${cohorteIdOf(row).toLowerCase()}`,
            projectId: PROJECT_ORBIT,
            model: SONNET,
            status: row.host,
            startedAt: T0 - AGE + (i + 1) * HOUR,
            lastActivityAt: row.endedAt ?? T0 - MIN,
            ticket: { key: row.key, id: `1${i}`, site: 'acme.atlassian.net', url: `https://acme.atlassian.net/browse/${row.key}`, summary: row.summary, type: 'Story' },
            // ORB-398 was taken by hand in cohorte and adopted (FR-17): its host has no parentId.
            ...(row.key === 'ORB-398' ? {} : { parentId: ORCH_EPIC }),
          },
        ]
      : [],
  );
  return [
    {
      ...base,
      id: ORCH_EPIC,
      name: 'oauth-retries',
      cwd: '~/.francois/orchestrators/oauth-retries',
      model: OPUS,
      status: 'idle',
      contextUsedTokens: 64_000,
      startedAt: T0 - AGE,
      lastActivityAt: T0 - 2 * MIN,
      orchestrator: { scope: [PROJECT_ORBIT], epic: { key: 'ORB-400', id: '400', site: 'acme.atlassian.net', url: 'https://acme.atlassian.net/browse/ORB-400', summary: 'OAuth retries are safe end to end', type: 'Epic' } },
    },
    ...hosts,
  ];
}

export function epicFleet(): FleetState {
  const steps = rows().map((row, i): FleetStep => {
    const index = i + 1;
    return {
      key: `${REQUEST}:${index}`,
      requestId: REQUEST,
      index,
      step: {
        name: row.name,
        task: row.summary,
        projectId: PROJECT_ORBIT,
        projectName: 'orbit',
        modelId: '',
        modelLabel: '',
        permissionMode: 'default',
        worktree: true,
        after: row.after ?? [],
        ticket: {
          ref: { key: row.key, id: `1${i}`, site: 'acme.atlassian.net', url: `https://acme.atlassian.net/browse/${row.key}`, summary: row.summary, type: 'Story' },
          root: DEMO_COHORTE_ROOT,
          acceptedAt: T0 - AGE,
          cohorteId: cohorteIdOf(row),
          accountId: 'acct-work',
        },
      },
      state: row.state,
      afterKeys: (row.after ?? []).map((n) => `${REQUEST}:${n}`),
      ...(row.host ? { sessionId: idOf(index) } : {}),
      ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
      ...(row.error ? { error: { code: 'INTERNAL' as const, message: row.error } } : {}),
      cohorte: { status: null, phase: null, pr: null, costUsd: 0, holdsSlot: false, ...row.cohorte },
    };
  });
  return {
    orchestratorId: ORCH_EPIC,
    paused: false,
    steps,
    meters: { active: 2, maxParallel: 2, sessions: 7, maxSessions: 8, tokensUsed: 420_000, tokensPartial: false, tokenBudget: 3_000_000, costUsd: 14.2, costBudgetUsd: 40 },
  };
}

const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString();

/** The features cohorte reads for the epic's tickets, in the demo's cohorte root. */
export function epicFeatures(): Record<string, CohorteFeatureState> {
  const out: Record<string, CohorteFeatureState> = {};
  const add = (row: Row, phase: string, waiting: Partial<CohorteFeatureState['waiting']>, over: Partial<CohorteFeatureState['feature']> = {}) => {
    const id = cohorteIdOf(row);
    out[id] = {
      feature: { id, ticketId: id, title: row.summary, phase, checkpoint: null, worktree: null, branch: `feat/${id.toLowerCase()}`, pr: null, rounds: 0, costUsd: row.cohorte?.costUsd ?? 0, error: null, warning: null, updatedAt: iso(MIN), ...over },
      waiting: { code: 'none', word: '', reason: null, ...waiting },
      drive: null,
      accountId: 'acct-work',
      polledAt: T0,
    };
  };
  const [merged, ready, auto, lead, , failed] = rows();
  add(merged, 'closing', { code: 'person', word: 'cp4', reason: 'Waiting on the acceptance.' }, { checkpoint: { kind: 'cp4', reason: null, openedAt: iso(20 * HOUR) } });
  add(ready, 'merging', { code: 'person', word: 'merging', reason: 'The pull request is ready to merge.' }, { pullRequest: ready.cohorte?.pr ?? null, pr: ready.cohorte?.pr?.url ?? null, checkpoint: null });
  add(auto, 'autopilot', { code: 'none' }, {
    rounds: 1,
    stages: [
      { stage: 'build', model: 'sonnet', status: 'done', costUsd: 1.2, startedAt: iso(80 * MIN), endedAt: iso(49 * MIN), note: '2 surfaces' },
      { stage: 'review', model: 'opus', status: 'done', costUsd: 0.9, startedAt: iso(49 * MIN), endedAt: iso(30 * MIN), note: 'round 1 · 2 findings' },
      { stage: 'fix', model: 'sonnet', status: 'running', costUsd: null, startedAt: iso(30 * MIN), endedAt: null, note: '1 finding left' },
    ],
  });
  add(lead, 'framing', { code: 'none' }, { projectId: 'demo', leadRunId: 'lead-416' });
  add(failed, 'failed', { code: 'error', word: 'failed', reason: 'npm test failed: 2 suites' }, { error: 'npm test failed: 2 suites' });
  return out;
}
