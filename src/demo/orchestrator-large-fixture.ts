// Demo orchestrator C — `release-0.48`, a large plan of twelve steps (Figma 60d 439:46659): two
// running, one parked on an approval, one on a question, one that did not start, six done, one
// queued on two others. Past 8 steps the timeline scrolls and the done cards fold.
//
// Same rules as orchestrator-fixtures.ts: no call at module scope.

import type { AgentInfo, BlockId, PermissionAsk, SessionEvent, SessionId, SessionMeta } from '../../contract/common';
import type { DiffSummary } from '../../contract/diff-view';
import type { FleetState, FleetStep, PlanStep } from '../../contract/orchestrator';
import { OPUS, PROJECT_INFRA, PROJECT_LEDGER, PROJECT_ORBIT, SONNET, T0 } from './fixtures';

const MIN = 60_000;
const SEC = 1000;

export const ORCH_LARGE = 'sess-orch-large';
const REQUEST = '48f1e7c0-0048-4b12-8c1d-1a49ef1ee701';
export const LARGE_ASK_BLOCK: BlockId = 'orch-large-ask-1';
export const LARGE_ASKER: SessionId = 'sess-large-6';

interface Row {
  name: string;
  task: string;
  projectId: string;
  projectName: string;
  branch: string;
  after?: number[];
  state: FleetStep['state'];
  /** Minutes since the orchestrator started, which was 28:10 ago. */
  from?: number;
  to?: number;
  /** When the current turn or the wait started, in ms before now. */
  since?: number;
  status?: SessionMeta['status'];
  diff?: [added: number, deleted: number, files: number];
  context?: number;
  said?: string;
}

const AGE = 28 * MIN + 10 * SEC;

const rows = (): Row[] => [
  { name: 'changelog', task: 'Write the 0.48 changelog.', projectId: PROJECT_LEDGER, projectName: 'ledger', branch: 'release/changelog', state: 'done', from: 1, to: 5, diff: [42, 3, 2], said: 'Changelog and migration note written.' },
  { name: 'auth-types', task: 'Share the auth types between the API and the web app.', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/auth-types', state: 'done', from: 1, to: 6, diff: [88, 21, 6], said: 'The auth types now come from one package.' },
  { name: 'retry-lib', task: 'Extract the retry helper.', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/retry-lib', state: 'done', from: 1.5, to: 8, diff: [96, 40, 5], said: 'withRetry is its own module, with its tests.' },
  { name: 'sdk-bump', task: 'Move every consumer to SDK 0.48.', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/sdk-bump', state: 'done', from: 2, to: 5.2, diff: [31, 18, 4], said: 'All consumers build against SDK 0.48.' },
  { name: 'orbit-api', task: 'Fix OAuth state loss on retry', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/oauth-retry', state: 'active', status: 'running', from: 5.3, since: 4 * MIN + 12 * SEC, diff: [97, 31, 7], context: 134_000 },
  { name: 'billing-retry', task: 'Port the retry fix to billing', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/billing-retry', state: 'active', status: 'awaiting_approval', from: 5.3, since: 2 * MIN + 5 * SEC, diff: [41, 12, 3], context: 58_700 },
  { name: 'docs-api', task: 'Refresh the API docs for 0.48', projectId: PROJECT_LEDGER, projectName: 'ledger', branch: 'docs/api-048', state: 'active', status: 'awaiting_input', from: 10.4, since: 6 * MIN + 2 * SEC, context: 22_000 },
  { name: 'infra-tf', task: 'Resize the retry queue', projectId: PROJECT_INFRA, projectName: 'infra', branch: 'feat/queue-size', state: 'active', status: 'running', from: 15, since: 48 * SEC, diff: [0, 0, 0], context: 61_000 },
  { name: 'worker-queue', task: 'Drain the worker queue before a deploy', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/worker-retry', state: 'failed', to: 11.6 },
  { name: 'metrics', task: 'Count the retries per route.', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'feat/metrics', state: 'done', from: 8, to: 14.7, diff: [55, 6, 3], said: 'Retries are counted per route, on the existing dashboard.' },
  { name: 'lint-fix', task: 'Clear the lint warnings.', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'chore/lint-fix', state: 'done', from: 12, to: 19.5, said: 'No lint warning is left.' },
  { name: 'e2e-release', task: 'Run the e2e suite against both fixes', projectId: PROJECT_ORBIT, projectName: 'orbit', branch: 'release/e2e', after: [5, 6], state: 'queued' },
];

const idOf = (index: number): SessionId => `sess-large-${index}`;
const started = (row: Row) => row.from !== undefined;
/** `minutes` after the orchestrator started. */
const at = (minutes: number) => T0 - AGE + minutes * MIN;

const planStep = (row: Row): PlanStep => ({
  name: row.name,
  task: row.task,
  projectId: row.projectId,
  projectName: row.projectName,
  modelId: SONNET.id,
  modelLabel: SONNET.label,
  permissionMode: 'acceptEdits',
  worktree: true,
  branch: row.branch,
  baseRef: 'origin/main',
  after: row.after ?? [],
});

export function largeSessions(base: Omit<SessionMeta, 'id' | 'name' | 'cwd' | 'status'>): SessionMeta[] {
  const children = rows().flatMap((row, i): SessionMeta[] =>
    started(row)
      ? [
          {
            ...base,
            id: idOf(i + 1),
            name: row.name,
            cwd: `~/code/${row.projectName}-worktrees/${row.branch.replace(/\//g, '-')}`,
            projectId: row.projectId,
            model: SONNET,
            permissionMode: 'acceptEdits',
            status: row.status ?? 'idle',
            contextUsedTokens: row.context ?? 31_000,
            startedAt: at(row.from ?? 0),
            lastActivityAt: row.to === undefined ? T0 : at(row.to),
            parentId: ORCH_LARGE,
            ...(row.projectId === PROJECT_INFRA ? { agentRuntime: 'codex' as const, protocol: 'openai' as const } : {}),
          },
        ]
      : [],
  );
  return [
    {
      ...base,
      id: ORCH_LARGE,
      name: 'release-0.48',
      cwd: '~/.francois/orchestrators/release-0.48',
      model: OPUS,
      status: 'running',
      contextUsedTokens: 88_000,
      startedAt: T0 - AGE,
      lastActivityAt: T0,
      orchestrator: { scope: [PROJECT_ORBIT, PROJECT_LEDGER, PROJECT_INFRA] },
    },
    ...children,
  ];
}

export function largeFleet(): FleetState {
  const steps = rows().map((row, i): FleetStep => {
    const index = i + 1;
    return {
      key: `${REQUEST}:${index}`,
      requestId: REQUEST,
      index,
      step: planStep(row),
      state: row.state,
      afterKeys: (row.after ?? []).map((n) => `${REQUEST}:${n}`),
      ...(started(row) ? { sessionId: idOf(index) } : {}),
      ...(row.to === undefined ? {} : { endedAt: at(row.to) }),
      ...(row.state === 'failed' ? { error: { code: 'WORKTREE_CREATE_FAILED' as const, message: 'Did not start: the branch is already in use' } } : {}),
    };
  });
  return {
    orchestratorId: ORCH_LARGE,
    paused: false,
    steps,
    meters: { active: 4, maxParallel: 4, sessions: 11, maxSessions: 16, tokensUsed: 2_400_000, tokensPartial: false, tokenBudget: 3_000_000 },
  };
}

/** `lint-fix` has none: its line says nothing, and the fold's total leaves it out. */
export function largeDiff(id: SessionId): DiffSummary | null {
  const row = rows().find((_, i) => idOf(i + 1) === id);
  if (!row?.diff) return null;
  const [totalAdd, totalDel, count] = row.diff;
  const files = Array.from({ length: count }, (_, i) => ({
    path: `src/${row.name}-${i + 1}.ts`,
    dir: 'src',
    name: `${row.name}-${i + 1}.ts`,
    additions: i === 0 ? totalAdd : 0,
    deletions: i === 0 ? totalDel : 0,
    status: 'modified' as const,
  }));
  return { files, totalAdd, totalDel };
}

export const largeSaid = (id: SessionId): { text: string; at: number } | null => {
  const row = rows().find((_, i) => idOf(i + 1) === id);
  return row?.said ? { text: row.said, at: at(row.to ?? 0) } : null;
};

/** When each turn or wait of this fleet started: the app only dates what it saw start. */
export function largeClocks(): { running: [SessionId, number][]; waiting: [SessionId, number][] } {
  const dated = (statuses: readonly SessionMeta['status'][]) =>
    rows().flatMap((row, i): [SessionId, number][] => (row.status && statuses.includes(row.status) && row.since !== undefined ? [[idOf(i + 1), T0 - row.since]] : []));
  return { running: dated(['running']), waiting: dated(['awaiting_approval', 'awaiting_input']) };
}

const LARGE_ASK: PermissionAsk = {
  toolName: 'Bash',
  summary: 'git push origin feat/billing-retry',
  inputJson: '{\n  "command": "git push origin feat/billing-retry"\n}',
  cwd: '~/code/orbit-worktrees/feat-billing-retry',
  pattern: 'Bash(git push:*)',
  patternLabel: 'git push (any arguments)',
};

const step = (sessionId: SessionId, blockId: string, tool: string, summary: string, meta?: string): SessionEvent[] => [
  { type: 'tool.start', sessionId, blockId, tool, summary },
  ...(meta === undefined ? [] : [{ type: 'tool.done' as const, sessionId, blockId, meta }]),
];

export function largeSignals(askOpen: boolean): SessionEvent[] {
  const api = idOf(5);
  const infra = idOf(8);
  return [
    { type: 'session.status', sessionId: api, status: 'running' },
    ...step(api, 'large-api-1', 'Read', 'auth/callback.ts', '176 lines'),
    ...step(api, 'large-api-2', 'Edit', 'auth/callback.ts', '+34 −19'),
    ...step(api, 'large-api-live', 'Edit', 'billing/src/charge.ts'),
    { type: 'session.status', sessionId: infra, status: 'running' },
    ...step(infra, 'large-infra-1', 'Read', 'queue/main.tf', '88 lines'),
    ...step(infra, 'large-infra-2', 'Bash', 'terraform init', 'done'),
    ...step(infra, 'large-infra-live', 'Bash', 'terraform plan'),
    {
      type: 'question.asked',
      sessionId: idOf(7),
      blockId: 'orch-large-question',
      questions: [{ question: 'Which base branch should the preview deploy target?', header: 'Base branch', multiSelect: false, options: [{ label: 'main', description: 'Production docs' }, { label: 'next', description: 'The 0.48 docs' }] }],
    },
    ...(askOpen ? [{ type: 'permission.asked' as const, sessionId: LARGE_ASKER, blockId: LARGE_ASK_BLOCK, ask: LARGE_ASK }] : []),
  ];
}

/** Two subagents on the step that runs. */
export function fleetAgents(sessionId: SessionId): AgentInfo[] {
  return ['reviewer', 'test-writer'].map((name) => ({
    id: `agent-${sessionId}-${name}`,
    sessionId,
    name,
    task: 'audit the retried callback',
    status: 'running',
    startedAt: T0 - 2 * MIN,
    background: true,
    lastActivity: 'Grep  req.query  ·  src',
    stepCount: 4,
  }));
}
