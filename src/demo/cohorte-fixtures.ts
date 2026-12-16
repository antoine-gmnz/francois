// cohorte-native-v4 FR-39 — the demo build's fake Cohorte project: one ticket per
// waiting kind, shaped by the contract (the CLI documents the core parses are
// pinned separately by its own fixtures). Pure data, nothing at module scope that
// runs — see the note in demo.ts about Rollup keeping module-scope calls.

import type {
  CohorteDetection,
  CohorteFeatureState,
  CohorteHealth,
  CohorteMetrics,
  CohorteRun,
  CohorteTicket,
  CohorteTicketRun,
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
    ? { state: 'detected', root: DEMO_COHORTE_ROOT, viaWorktree: startDir !== DEMO_COHORTE_ROOT, cli: { version: '1.0.1', path: '/usr/local/bin/cohorte' }, supportedRange: '>=1.0.0 <2.0.0' }
    : { state: 'not-detected', supportedRange: '>=1.0.0 <2.0.0' };
}

function ticket(id: string, title: string, status: CohorteTicket['status'], over: Partial<CohorteTicket> = {}): CohorteTicket {
  return { id, title, type: 'feature', status, priority: 'medium', size: 'M', requester: 'ana', need: title, criteria: [], parent: null, dependsOn: [], key: null, pr: null, updated: iso(5), ...over };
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

const cp = (kind: 'cp0' | 'cp1' | 'cp2' | 'cp3', reason: string) => ({ kind, reason, openedAt: iso(3) });

function demoRun(): CohorteTicketRun {
  const row = (id: string, title: string, over: Partial<CohorteTicketRun['tickets'][number]>) => ({ id, title, state: 'waiting', phase: null, dependsOn: [], waitingOn: [], pr: null, error: null, ...over });
  return {
    key: 'billing',
    epic: { id: 'billing', title: 'Billing' },
    state: 'waiting',
    running: false,
    parallel: 2,
    order: ['invoice-model', 'customer-emails', 'send-invoices'],
    startedAt: iso(40),
    updatedAt: iso(2),
    tickets: [
      row('invoice-model', 'Invoice model', { state: 'you', phase: 'autopilot' }),
      row('customer-emails', 'Customer emails', { state: 'you', phase: 'cp1' }),
      row('send-invoices', 'Send invoices', { dependsOn: ['invoice-model'], waitingOn: ['invoice-model'] }),
    ],
    waiting: [
      { kind: 'lost', ticket: 'invoice-model', reason: 'the process driving it died' },
      { kind: 'cp1', ticket: 'customer-emails', reason: 'the plan is ready' },
    ],
  };
}

export function demoCohorteData(): CohorteTicketsData {
  const features: Record<string, CohorteFeatureState> = {
    'T-41': feature('T-41', 'Retry failed webhooks', 'framing', { code: 'lead', word: 'lead', reason: 'the lead waits for your reply' }, {
      projectId: 'demo',
      leadRunId: 'lead-41',
      createdAt: iso(30),
      stages: [{ stage: 'lead', runId: 'lead-41', model: 'opus', status: 'done', costUsd: 1.84, startedAt: iso(29), endedAt: iso(26), note: null }],
    }),
    'T-42': {
      ...feature('T-42', 'Rate-limit the public API', 'cp2', { code: 'question', word: 'question', reason: 'The lead needs two decisions before it freezes the plan.', questions: ['Which store backs the counters: Redis or Postgres?', { question: 'Should 429s carry a Retry-After header?' }] }, {
        checkpoint: cp('cp2', 'Open questions'),
        worktree: '~/code/orbit-rate-limit',
        stages: [
          { stage: 'build', model: 'sonnet', status: 'done', costUsd: 0.5, startedAt: iso(20), endedAt: iso(16), note: null },
          { stage: 'review', model: 'opus', status: 'failed', costUsd: 0.3, startedAt: iso(16), endedAt: iso(13), note: '2 blocking findings' },
          { stage: 'fix', model: 'sonnet', status: 'stopped', costUsd: null, startedAt: iso(13), endedAt: iso(12), note: null },
        ],
      }),
      drive: {
        pid: 4121,
        log: '/tmp/cohorte/T-42.log',
        running: false,
        startedAt: iso(20),
        tail: [
          `# cohorte autopilot T-42 --project /code/orbit --no-interactive — ${iso(20)}`,
          '▶ build · sonnet',
          '  decider: Which validation library? → zod (Recommended) (spec §5)',
          '✓ build · done ($0.50)',
          '▶ review · opus',
          'error: npm test failed — 2 of 48 tests in limiter.test.ts',
          '✗ review · failed ($0.30) · 2 blocking findings',
          '▶ fix · sonnet',
          '✗ fix · stopped',
        ],
      },
    },
    'T-43': feature('T-43', 'Audit log export', 'cp1', { code: 'checkpoint', word: 'cp1', reason: 'Frame is ready for your approval.' }, {
      checkpoint: cp('cp1', 'Frame is ready for your approval.'),
      worktree: '~/code/orbit-audit-log-export',
      spec: '~/code/orbit-audit-log-export/specs/T-43.md',
      createdAt: iso(40),
      plan: {
        summary: 'Admins export the audit log as CSV or NDJSON for a date range, streamed so a year of events never sits in memory.',
        criteria: [
          { id: 'C1', text: 'An admin picks a range and a format and gets a download' },
          { id: 'C2', text: 'Exports over 100k rows stream without buffering' },
          { id: 'C3', text: 'Non-admins get a 403' },
        ],
        surfaces: [
          { key: 'api', tasks: ['GET /audit/export with range + format, streamed', 'Role check on the route'] },
          { key: 'web', tasks: ['Export dialog on the audit page'] },
        ],
        risks: ['Large ranges hold a read transaction open for minutes'],
        assumptions: ['Timestamps are exported in UTC'],
        questions: [],
        size: 'M',
      },
      projectId: 'demo',
      leadRunId: 'lead-43',
      stages: [{ stage: 'lead', runId: 'lead-43', model: 'opus', status: 'done', costUsd: 0.62, startedAt: iso(38), endedAt: iso(31), note: null }],
      decisions: [
        { stage: '', question: 'Which formats first?', options: ['CSV and NDJSON', 'CSV only'], chosen: 'CSV and NDJSON', by: 'human', rationale: null, at: iso(33) },
        { stage: '', question: 'How to stream a year of events?', chosen: 'a database cursor', by: 'decider', source: { kind: 'spec', ref: '§2', quote: 'never hold an export in memory' }, rationale: 'the audit spec says so', at: iso(32) },
        { stage: '', question: 'Which library writes the CSV?', chosen: 'csv-stringify', by: 'decider', source: { kind: 'recommendation', ref: null, quote: null }, rationale: 'reversible', at: iso(32) },
        { stage: 'cp1', question: 'CP1 · the plan is ready', chosen: 'correct', by: 'remote', rationale: 'relayed from a Claude Code session — the developer said: "keep the date range"', at: iso(31) },
      ],
    }),
    'T-50': {
      ...feature('T-50', 'Fix the command menu', 'framing', { code: 'none', word: 'framing' }, {
        worktree: '~/code/orbit-fix-command-menu',
        createdAt: iso(12),
        costUsd: 0.18,
        projectId: 'demo',
        leadRunId: 'lead-50',
        currentRunId: 'lead-50',
        stages: [{ stage: 'lead', runId: 'lead-50', model: 'opus', status: 'running', costUsd: null, startedAt: iso(2), endedAt: null, note: null }],
        decisions: [{ stage: 'lead', question: 'Reply to the lead', chosen: 'reply', by: 'human', rationale: 'Do as you think is better', at: iso(2) }],
      }),
      drive: { pid: 5120, log: '/tmp/cohorte/T-50.log', running: true, startedAt: iso(2), tail: ['# cohorte lead T-50 --note=Do as you think is better --no-interactive', 'lead: reading src/features/commands', 'lead: drafting the plan'] },
    },
    'T-44': feature('T-44', 'Dark mode for the dashboard', 'cp3', { code: 'person', word: 'cp3', reason: 'Reviewed and verified — ready to ship.' }, { checkpoint: cp('cp3', 'Reviewed and verified — ready to ship.'), pr: 'https://github.com/acme/orbit/pull/812' }),
    'T-45': feature('T-45', 'Migrate sessions to Postgres', 'autopilot', { code: 'elsewhere', word: 'elsewhere', reason: null, driver: { by: 'ui', pid: 812 } }),
    'T-46': feature('T-46', 'SSO login', 'failed', { code: 'error', word: 'failed', reason: 'Verification failed: 3 tests red.' }, { error: 'Verification failed: 3 tests red.' }),
    'invoice-model': feature('invoice-model', 'Invoice model', 'autopilot', { code: 'lost', word: 'lost', reason: 'the process driving it (pid 5654) died — cohorte autopilot invoice-model resumes it' }),
    'customer-emails': feature('customer-emails', 'Customer emails', 'cp1', { code: 'checkpoint', word: 'cp1', reason: 'the plan is ready' }, { checkpoint: cp('cp1', 'the plan is ready') }),
    'T-48': feature('T-48', 'Billing page', 'done', { code: 'none', word: 'done' }),
    'T-49': feature('T-49', 'Webhook signing', 'merging', { code: 'person', word: 'merge', reason: 'CI is green.' }),
  };
  const tickets: CohorteTicket[] = [
    ticket('T-40', 'Idea: usage digest e-mail', 'validate', { priority: 'low' }),
    ticket('T-47', 'Slow-query dashboard', 'backlog', { priority: 'high', type: 'tech' }),
    ticket('T-41', 'Retry failed webhooks', 'framing'),
    ticket('T-42', 'Rate-limit the public API', 'checkpoint', { priority: 'high' }),
    ticket('T-43', 'Audit log export', 'checkpoint', { need: 'Compliance asks for the audit log as a file every quarter.', criteria: ['CSV and NDJSON', 'Any date range'] }),
    ticket('T-44', 'Dark mode for the dashboard', 'pr', { pr: 'https://github.com/acme/orbit/pull/812' }),
    ticket('T-45', 'Migrate sessions to Postgres', 'building', { type: 'tech' }),
    ticket('T-46', 'SSO login', 'building', { type: 'bug' }),
    ticket('T-48', 'Billing page', 'done'),
    ticket('T-49', 'Webhook signing', 'pr'),
    ticket('T-50', 'Fix the command menu', 'framing', { type: 'bug', need: 'Clicking a command sends it at once — there is no way to type its arguments first.', criteria: ['A click inserts the command and lets me type'] }),
    ticket('billing', 'Billing', 'backlog', { type: 'epic', need: 'The office sends every invoice by hand.' }),
    ticket('invoice-model', 'Invoice model', 'building', { type: 'tech', parent: 'billing', key: 'ORB-412' }),
    ticket('customer-emails', 'Customer emails', 'framing', { parent: 'billing', key: 'ORB-413', criteria: ['An invoice is e-mailed once'] }),
    ticket('send-invoices', 'Send invoices', 'backlog', { parent: 'billing', key: 'ORB-414', dependsOn: ['invoice-model'], criteria: ['Every open invoice is sent on the 1st'] }),
    ticket('T-30', 'Healthcheck endpoint', 'done'),
  ];
  return { tickets, features, runs: [demoRun()], provider: 'markdown' };
}

const at = (minutesAgo: number) => T - minutesAgo * 60_000;
const tools = (m: number, ...calls: [string, string][]) => calls.map(([name, summary]) => ({ kind: 'tool' as const, at: at(m), name, summary }));

/** The agents' run records (`cohorte_run`): what the lead said and asked. */
export function demoCohorteRun(runId: string): CohorteRun | null {
  const base = { model: 'opus', dropped: 0, endedAt: null };
  switch (runId) {
    case 'lead-41':
      return {
        ...base,
        id: runId,
        command: '/cohorte-plan T-41',
        status: 'done',
        startedAt: iso(29),
        entries: [
          ...tools(29, ['Grep', 'src/webhooks'], ['Read', 'src/webhooks/deliver.ts'], ['Read', 'src/webhooks/queue.ts'], ['Grep', 'retry']),
          { kind: 'text', at: at(28), text: 'Deliveries already retry three times with a fixed 30 s delay, all from one global queue. Before I write the plan I need two decisions from you.' },
          ...tools(27, ['Read', 'specs/webhooks.md']),
          {
            kind: 'question',
            at: at(26),
            questions: [
              {
                question: 'Should retries back off per endpoint, or globally for the whole queue?',
                header: 'Backoff',
                multiSelect: false,
                options: [
                  { label: 'Per endpoint (Recommended)', description: 'A slow customer endpoint does not delay everybody else.' },
                  { label: 'Global', description: 'Simpler: one schedule for the whole queue.' },
                ],
              },
              {
                question: 'How many attempts before a delivery is marked failed?',
                header: 'Attempts',
                multiSelect: false,
                options: [
                  { label: '5 over ~1 hour (Recommended)', description: 'Exponential: 1m, 2m, 4m, 8m, 16m.' },
                  { label: '8 over ~24 hours', description: 'Covers a customer outage overnight.' },
                ],
              },
              {
                question: 'What should happen once it finally fails?',
                header: 'On failure',
                multiSelect: true,
                options: [
                  { label: 'Email the endpoint owner', description: null },
                  { label: 'Show it in the dashboard', description: null },
                  { label: 'Disable the endpoint', description: 'After 3 failed deliveries in a row.' },
                ],
              },
            ],
          },
          { kind: 'result', at: at(26), ok: false, costUsd: 1.84 },
        ],
      };
    case 'lead-50':
      return {
        ...base,
        id: runId,
        command: '/cohorte-plan T-50',
        status: 'running',
        startedAt: iso(12),
        entries: [
          ...tools(12, ['Grep', 'src/features/commands'], ['Read', 'SlashMenu.tsx']),
          { kind: 'text', at: at(11), text: 'There is no "command menu" by that name; I take it to mean the "/" popup above the composer.' },
          {
            kind: 'question',
            at: at(10),
            questions: [
              { question: 'Is the menu the "/" autocomplete popup above the composer?', header: 'Surface', multiSelect: false, options: [{ label: 'Yes, the / popup (Recommended)', description: null }, { label: 'Skills pane', description: null }] },
            ],
          },
          { kind: 'result', at: at(10), ok: false, costUsd: 0.18 },
          { kind: 'reply', at: at(2), text: 'Surface: Yes, the / popup (Recommended)\nDo as you think is better for the rest.' },
          ...tools(1, ['Read', 'ComposerPane.tsx'], ['Read', 'slash-menu.ts'], ['Read', 'styles.css']),
          { kind: 'text', at: at(1), text: 'Drafting the plan: a click will insert "/name " like Tab does, and the popup moves to the Graphite & Signal tokens.' },
        ],
      };
    case 'lead-43':
      return {
        ...base,
        id: runId,
        command: '/cohorte-plan T-43',
        status: 'done',
        startedAt: iso(38),
        endedAt: iso(31),
        entries: [
          ...tools(38, ['Grep', 'audit'], ['Read', 'src/audit/log.ts'], ['Read', 'src/api/routes.ts']),
          { kind: 'text', at: at(31), text: 'The plan is ready: a streamed export endpoint plus a dialog on the audit page. Approve it to start the build, or correct it in the card above.' },
          { kind: 'result', at: at(31), ok: true, costUsd: 0.62 },
        ],
      };
    default:
      return null;
  }
}

export function demoCohorteHealth(): CohorteHealth {
  return {
    checks: [
      { id: 'cli', label: 'cohorte CLI', status: 'ok', detail: '1.0.1' },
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
