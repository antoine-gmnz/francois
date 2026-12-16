// Demo orchestrators — three Orchestrator sessions for capturing the orchestrator UI (specs/orchestrator.md).
//
//   A `release-0.47`  conducting a fleet of five steps (Figma 60c 435:45767): two running children,
//                     one with subagents and one on Codex with a clean tree, one parked on an
//                     approval, one done, one queued on two others.
//   B `docs-sweep`    holding a pending plan (four steps, one `after: [1, 2]`), nothing accepted yet.
//   C `release-0.48`  a large plan of twelve steps (60d 439:46659): orchestrator-large-fixture.ts.
//
// Same rules as fixtures.ts: everything at module scope is a literal or a spread — no top-level
// call — so Rollup can drop the module from a shipped bundle (scripts/capture/no-demo.test.mjs).
// The mutable state lives in `orchestratorDemoState()`, built by demo.ts's start().

import type { AgentInfo, BlockId, PermissionAsk, Result, SessionEvent, SessionId, SessionMeta } from '../../contract/common';
import type { StepDetail } from '../../contract/command-inspect';
import type { ConversationBlock } from '../../contract/conversation-view';
import type { DiffSummary } from '../../contract/diff-view';
import type {
  FleetState,
  FleetStep,
  OrchestratorConfig,
  OrchestratorCreateInput,
  OrchestratorEvent,
  PlanStep,
  SpawnPlan,
} from '../../contract/orchestrator';
import { epicFleet, epicSessions, ORCH_EPIC } from './orchestrator-epic-fixture';
import { fleetAgents, largeClocks, largeDiff, largeFleet, largeSaid, largeSessions, largeSignals, LARGE_ASKER, LARGE_ASK_BLOCK, ORCH_LARGE } from './orchestrator-large-fixture';
import { HAIKU, MODELS, OPUS, PROJECTS, PROJECT_INFRA, PROJECT_LEDGER, PROJECT_ORBIT, SONNET, T0 } from './fixtures';

const MIN = 60_000;

export const ORCH_RELEASE = 'sess-orch-release';
export const ORCH_DOCS = 'sess-orch-docs';

const C_CHANGELOG = 'sess-orch-changelog';
const C_DEPS = 'sess-orch-deps-bump';
const C_LEDGER = 'sess-orch-ledger-notes';
const C_INFRA = 'sess-orch-infra-queue';

/** The conductor A started 12:40 ago, like the mock's. */
const A_AGE = 760_000;

const REQ_RELEASE = 'b5d1c0de-0047-4a11-9e0f-5e1ea5e00047';
const REQ_DOCS = 'd0c5a7e1-1f2b-4c3d-8e4f-docs5weep001';

const ASK_BLOCK: BlockId = 'orch-deps-ask-1';
const SPAWN_ROW_A: BlockId = 'orch-a-spawn';
const SPAWN_ROW_B: BlockId = 'orch-b-spawn';

const ORCH_BASE: Omit<SessionMeta, 'id' | 'name' | 'cwd' | 'status'> = {
  model: OPUS,
  contextUsedTokens: 0,
  contextLimitTokens: 1_000_000,
  startedAt: T0 - 30 * MIN,
  lastActivityAt: T0 - 1 * MIN,
  permissionMode: 'default',
  permissionModeSince: 0,
  runtime: 'native',
  accountId: 'acct-work',
  agentRuntime: 'claude-code',
  protocol: 'anthropic',
  responseMode: 'default',
  allowGit: false,
};

const worktree = (project: string, branch: string) => ({
  branch,
  baseRef: 'origin/main',
  path: `~/code/${project}-worktrees/${branch.replace(/\//g, '-')}`,
  sourceRepoRoot: `~/code/${project}`,
  createdBranch: true,
  fetched: true,
});

/** Fresh copies — called by demo.ts's start(), never at module scope. */
export function orchestratorSessions(): SessionMeta[] {
  return [
  {
    ...ORCH_BASE,
    id: ORCH_RELEASE,
    name: 'release-0.47',
    cwd: '~/.francois/orchestrators/release-0.47',
    status: 'running',
    contextUsedTokens: 61_400,
    startedAt: T0 - A_AGE,
    lastActivityAt: T0,
    orchestrator: { scope: [PROJECT_ORBIT, PROJECT_LEDGER, PROJECT_INFRA] },
  },
  {
    ...ORCH_BASE,
    id: ORCH_DOCS,
    name: 'docs-sweep',
    cwd: '~/.francois/orchestrators/docs-sweep',
    status: 'idle',
    contextUsedTokens: 18_900,
    startedAt: T0 - 9 * MIN,
    lastActivityAt: T0 - 1 * MIN,
    orchestrator: { scope: [PROJECT_ORBIT, PROJECT_LEDGER] },
  },
  {
    ...ORCH_BASE,
    id: C_CHANGELOG,
    name: 'api-changelog',
    cwd: '~/code/orbit-worktrees/release-api-changelog',
    projectId: PROJECT_ORBIT,
    model: SONNET,
    permissionMode: 'acceptEdits',
    status: 'running',
    contextUsedTokens: 142_300,
    startedAt: T0 - A_AGE + 1.2 * MIN,
    lastActivityAt: T0,
    parentId: ORCH_RELEASE,
    worktree: worktree('orbit', 'release/api-changelog'),
  },
  {
    ...ORCH_BASE,
    id: C_DEPS,
    name: 'deps-bump',
    cwd: '~/code/orbit-worktrees/release-deps-bump',
    projectId: PROJECT_ORBIT,
    model: SONNET,
    permissionMode: 'acceptEdits',
    status: 'awaiting_approval',
    contextUsedTokens: 58_700,
    startedAt: T0 - A_AGE + 1.2 * MIN,
    lastActivityAt: T0 - 3 * MIN,
    parentId: ORCH_RELEASE,
    worktree: worktree('orbit', 'release/deps-bump'),
  },
  {
    ...ORCH_BASE,
    id: C_LEDGER,
    name: 'ledger-notes',
    cwd: '~/code/ledger-worktrees/release-ledger-notes',
    projectId: PROJECT_LEDGER,
    model: HAIKU,
    contextLimitTokens: 200_000,
    permissionMode: 'acceptEdits',
    status: 'idle',
    contextUsedTokens: 31_200,
    startedAt: T0 - A_AGE + 1.2 * MIN,
    lastActivityAt: T0 - 6 * MIN,
    parentId: ORCH_RELEASE,
    worktree: worktree('ledger', 'release/ledger-notes'),
  },
  {
    ...ORCH_BASE,
    id: C_INFRA,
    name: 'infra-queue',
    cwd: '~/code/infra-worktrees/release-infra-queue',
    projectId: PROJECT_INFRA,
    agentRuntime: 'codex',
    protocol: 'openai',
    permissionMode: 'acceptEdits',
    status: 'running',
    contextUsedTokens: 61_000,
    startedAt: T0 - 6 * MIN,
    lastActivityAt: T0,
    parentId: ORCH_RELEASE,
    worktree: worktree('infra', 'release/infra-queue'),
  },
  ...largeSessions(ORCH_BASE),
  ...epicSessions(ORCH_BASE),
];
}

/** The children's working trees — the Fleet cards' diff line. */
export const ORCH_DIFF: Record<string, DiffSummary> = {
  [C_CHANGELOG]: {
    files: [
      { path: 'CHANGELOG.md', dir: '', name: 'CHANGELOG.md', additions: 64, deletions: 3, status: 'modified' },
      { path: 'docs/api/v0.47.md', dir: 'docs/api', name: 'v0.47.md', additions: 118, deletions: 0, status: 'added' },
    ],
    totalAdd: 182,
    totalDel: 3,
  },
  [C_INFRA]: { files: [], totalAdd: 0, totalDel: 0 },
  [C_DEPS]: {
    files: [
      { path: 'package.json', dir: '', name: 'package.json', additions: 4, deletions: 4, status: 'modified' },
      { path: 'package-lock.json', dir: '', name: 'package-lock.json', additions: 212, deletions: 187, status: 'modified' },
      { path: 'src/sdk/client.ts', dir: 'src/sdk', name: 'client.ts', additions: 9, deletions: 6, status: 'modified' },
    ],
    totalAdd: 225,
    totalDel: 197,
  },
  [C_LEDGER]: {
    files: [{ path: 'RELEASE_NOTES.md', dir: '', name: 'RELEASE_NOTES.md', additions: 41, deletions: 0, status: 'added' }],
    totalAdd: 41,
    totalDel: 0,
  },
};

export const DEPS_ASK: PermissionAsk = {
  toolName: 'Bash',
  summary: 'npm install @orbit/sdk@0.47.0 --save-exact',
  inputJson: '{\n  "command": "npm install @orbit/sdk@0.47.0 --save-exact",\n  "description": "Pin the SDK to the release version"\n}',
  cwd: '~/code/orbit-worktrees/release-deps-bump',
  pattern: 'Bash(npm install:*)',
  patternLabel: 'npm install (any arguments)',
};

// ---------- plans ----------

const step = (p: Omit<PlanStep, 'permissionMode' | 'worktree' | 'baseRef'> & { worktree?: boolean }): PlanStep => ({
  permissionMode: 'acceptEdits',
  worktree: p.worktree ?? true,
  ...(p.worktree === false ? {} : { baseRef: 'origin/main' }),
  ...p,
});

function releaseSteps(): PlanStep[] {
  return [
  { name: 'api-changelog', task: 'Write the 0.47 API changelog from the merged PRs since v0.46.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: SONNET.id, modelLabel: SONNET.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/api-changelog', baseRef: 'origin/main', after: [] },
  { name: 'deps-bump', task: 'Pin @orbit/sdk to 0.47.0 across the API and fix what breaks.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: SONNET.id, modelLabel: SONNET.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/deps-bump', baseRef: 'origin/main', after: [] },
  { name: 'ledger-notes', task: 'Draft the ledger release notes for the 0.47 consumer changes.', projectId: PROJECT_LEDGER, projectName: 'ledger', modelId: HAIKU.id, modelLabel: HAIKU.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/ledger-notes', baseRef: 'origin/main', after: [] },
  { name: 'infra-queue', task: 'Resize the retry queue for the 0.47 traffic.', projectId: PROJECT_INFRA, projectName: 'infra', modelId: HAIKU.id, modelLabel: HAIKU.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/infra-queue', baseRef: 'origin/main', after: [] },
  { name: 'release-notes', task: 'Assemble the public release notes from the changelog and the dependency bump.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: OPUS.id, modelLabel: OPUS.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/notes', baseRef: 'origin/main', after: [1, 2] },
];
}

const key = (requestId: string, index: number) => `${requestId}:${index}`;

function releaseFleetSteps(): FleetStep[] {
  const RELEASE_STEPS = releaseSteps();
  return [
  { key: key(REQ_RELEASE, 1), requestId: REQ_RELEASE, index: 1, step: RELEASE_STEPS[0], state: 'active', sessionId: C_CHANGELOG, afterKeys: [] },
  { key: key(REQ_RELEASE, 2), requestId: REQ_RELEASE, index: 2, step: RELEASE_STEPS[1], state: 'active', sessionId: C_DEPS, afterKeys: [] },
  { key: key(REQ_RELEASE, 3), requestId: REQ_RELEASE, index: 3, step: RELEASE_STEPS[2], state: 'done', sessionId: C_LEDGER, afterKeys: [], endedAt: T0 - 6 * MIN },
  { key: key(REQ_RELEASE, 4), requestId: REQ_RELEASE, index: 4, step: RELEASE_STEPS[3], state: 'active', sessionId: C_INFRA, afterKeys: [] },
  { key: key(REQ_RELEASE, 5), requestId: REQ_RELEASE, index: 5, step: RELEASE_STEPS[4], state: 'queued', afterKeys: [key(REQ_RELEASE, 1), key(REQ_RELEASE, 2)] },
];
}

function docsSteps(): PlanStep[] {
  return [
  step({ name: 'api-reference', task: 'Regenerate the API reference from the OpenAPI spec and fix every broken example.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: SONNET.id, modelLabel: SONNET.label, branch: 'docs/api-reference', after: [] }),
  step({ name: 'sdk-guides', task: 'Update the SDK guides for the retry and pagination changes.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: SONNET.id, modelLabel: SONNET.label, branch: 'docs/sdk-guides', after: [] }),
  step({ name: 'ledger-readme', task: 'Bring the ledger README in line with the current CLI flags.', projectId: PROJECT_LEDGER, projectName: 'ledger', modelId: SONNET.id, modelLabel: SONNET.label, branch: 'docs/ledger-readme', after: [] }),
  step({ name: 'docs-index', task: 'Rebuild the docs index and cross-links once the reference and guides land.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: SONNET.id, modelLabel: SONNET.label, branch: 'docs/index', after: [1, 2] }),
];
}

const DOCS_ARGV = 'francois session spawn --parent docs-sweep --worktree --model claude-sonnet-5 --accept-edits ×4';

const CONFIG_BASE: Omit<OrchestratorConfig, 'goal' | 'scope'> = {
  limits: { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 },
  childDefaults: { permissionMode: 'auto', worktree: true, allowGit: false },
  askBeforeSpawning: true,
};

// ---------- conductor transcripts ----------

const tool = (blockId: string, at: number, tool: string, summary: string, meta: string, hasDetail = false): ConversationBlock => ({
  kind: 'tool',
  blockId,
  at,
  isStreaming: false,
  tool,
  glyph: tool === 'Read' ? '⧉' : tool === 'Grep' ? '⌕' : '●',
  glyphColor: '#8b93a3',
  bodyColor: '#8b93a3',
  summary,
  meta,
  ...(hasDetail ? { hasDetail: true } : {}),
});

const say = (blockId: string, at: number, text: string): ConversationBlock => ({
  kind: 'assistant',
  blockId,
  at,
  isStreaming: false,
  glyph: '●',
  glyphColor: '#8b93a3',
  bodyColor: '#c3c9d4',
  text,
});

export function orchestratorTranscript(id: SessionId): ConversationBlock[] | null {
  if (id === ORCH_RELEASE) {
    return [
      { kind: 'user', blockId: 'orch-a-u1', at: T0 - A_AGE, isStreaming: false, text: 'Cut release 0.47 across orbit, ledger and infra: changelog, dependency bump, ledger notes, the retry queue, then the public release notes.' },
      say('orch-a-a1', T0 - 12.5 * MIN, 'Five pieces of work, two of them independent of everything else. I will run the changelog and the bump in parallel, the ledger notes and the queue beside them, and hold the public notes until the first two land.'),
      tool('orch-a-t1', T0 - 12.2 * MIN, 'Bash', 'git log v0.46..main --oneline | wc -l', '87 lines'),
      tool(SPAWN_ROW_A, T0 - 12 * MIN, 'Bash', 'francois session spawn --parent release-0.47 --worktree ×5', '6 lines', true),
      say('orch-a-a2', T0 - 11.5 * MIN, 'Plan accepted. Three sessions started and infra-queue follows; release-notes waits on api-changelog and deps-bump.'),
      tool('orch-a-t2', T0 - 2 * MIN, 'Bash', 'francois session wait --parent release-0.47', '3 lines', true),
    ];
  }
  if (id === ORCH_DOCS) {
    return [
      { kind: 'user', blockId: 'orch-b-u1', at: T0 - 9 * MIN, isStreaming: false, text: 'Sweep the docs: regenerate the API reference, update the SDK guides and the ledger README, then rebuild the index.' },
      say('orch-b-a1', T0 - 8 * MIN, 'Three independent rewrites and one that depends on two of them. Each in its own worktree, Sonnet throughout, edits accepted — the index waits for the reference and the guides.'),
      tool(SPAWN_ROW_B, T0 - 1 * MIN, 'Bash', DOCS_ARGV, '4 lines', true),
    ];
  }
  if (id === C_LEDGER) {
    return [
      { kind: 'user', blockId: 'orch-ledger-u1', at: T0 - 11.4 * MIN, isStreaming: false, text: 'Draft the ledger release notes for the 0.47 consumer changes.' },
      tool('orch-ledger-t1', T0 - 7 * MIN, 'Write', 'RELEASE_NOTES.md', '+41'),
      say('orch-ledger-a1', T0 - 6 * MIN, 'Release notes drafted, with a migration note for the renamed consumer.'),
    ];
  }
  const said = largeSaid(id);
  return said ? [say(`${id}-said`, said.at, said.text)] : null;
}

export function orchestratorStepDetail(sessionId: SessionId, blockId: BlockId): StepDetail | null {
  const rows: Record<string, { command: string; text: string }> = {
    [SPAWN_ROW_A]: {
      command: 'francois session spawn --parent release-0.47 --worktree --plan release.json',
      text: `request ${REQ_RELEASE} accepted\n  1 api-changelog  started\n  2 deps-bump      started\n  3 ledger-notes   started\n  4 infra-queue    queued (parallel)\n  5 release-notes  queued (after 1, 2)\n`,
    },
    'orch-a-t2': { command: 'francois session wait --parent release-0.47', text: 'ledger-notes  done\ndeps-bump     awaiting approval\napi-changelog running\n' },
    [SPAWN_ROW_B]: {
      command: `${DOCS_ARGV.replace(' ×4', '')} --plan docs.json`,
      text: `request ${REQ_DOCS} awaiting approval\n  4 steps · after: docs-index ← 1, 2\n  approve in Francois, or edit the plan\n`,
    },
  };
  const row = rows[blockId];
  if (!row || (sessionId !== ORCH_RELEASE && sessionId !== ORCH_DOCS)) return null;
  const lines = row.text.split('\n').length - 1;
  return {
    blockId,
    tool: 'Bash',
    cwd: '~/.francois/orchestrators',
    runtime: 'native',
    startedAt: T0 - 2 * MIN,
    endedAt: T0 - 2 * MIN + 1_400,
    isError: false,
    body: { kind: 'command', command: { command: row.command }, output: { text: row.text, totalLines: lines, totalBytes: row.text.length, droppedLines: 0 } },
  };
}

// ---------- the live fake core ----------

export interface OrchestratorDemoState {
  fleets: Map<SessionId, FleetState>;
  configs: Map<SessionId, OrchestratorConfig>;
  /** The deps-bump child's ask, until it is answered. */
  askOpen: boolean;
  /** Same, for the large plan's billing-retry. */
  largeAskOpen: boolean;
}

/** Built by demo.ts's start() — never at module scope. */
export function orchestratorDemoState(): OrchestratorDemoState {
  const releaseFleet: FleetState = {
    orchestratorId: ORCH_RELEASE,
    paused: false,
    steps: releaseFleetSteps(),
    meters: { active: 3, maxParallel: 4, sessions: 4, maxSessions: 8, tokensUsed: 1_240_000, tokensPartial: true, tokenBudget: 3_000_000 },
  };
  const docsFleet: FleetState = {
    orchestratorId: ORCH_DOCS,
    paused: false,
    pending: { requestId: REQ_DOCS, orchestratorId: ORCH_DOCS, createdAt: T0 - 1 * MIN, steps: docsSteps(), argv: DOCS_ARGV },
    steps: [],
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000 },
  };
  return {
    fleets: new Map([
      [ORCH_RELEASE, releaseFleet],
      [ORCH_DOCS, docsFleet],
      [ORCH_LARGE, largeFleet()],
      [ORCH_EPIC, epicFleet()],
    ]),
    configs: new Map([
      [ORCH_RELEASE, { ...CONFIG_BASE, goal: 'Cut release 0.47 across orbit, ledger and infra.', scope: [PROJECT_ORBIT, PROJECT_LEDGER, PROJECT_INFRA] }],
      [ORCH_LARGE, { ...CONFIG_BASE, limits: { maxParallel: 4, maxSessions: 16, tokenBudget: 3_000_000 }, goal: 'Cut release 0.48.', scope: [PROJECT_ORBIT, PROJECT_LEDGER, PROJECT_INFRA] }],
      [ORCH_EPIC, { ...CONFIG_BASE, limits: { maxParallel: 2, maxSessions: 8, tokenBudget: 3_000_000, costBudgetUsd: 40 }, goal: 'OAuth retries are safe end to end.', scope: [PROJECT_ORBIT] }],
      [ORCH_DOCS, { ...CONFIG_BASE, goal: 'Sweep the docs: API reference, SDK guides, ledger README, index.', scope: [PROJECT_ORBIT, PROJECT_LEDGER] }],
    ]),
    askOpen: true,
    largeAskOpen: true,
  };
}

/** The children's live signals the roster and the Fleet read from the session stream. */
export function orchestratorSignals(st: OrchestratorDemoState): SessionEvent[] {
  const out: SessionEvent[] = [
    { type: 'session.status', sessionId: ORCH_RELEASE, status: 'running' },
    { type: 'tool.start', sessionId: ORCH_RELEASE, blockId: 'orch-a-live', tool: 'Bash', summary: 'francois session wait --parent release-0.47' },
    { type: 'session.status', sessionId: C_CHANGELOG, status: 'running' },
    { type: 'tool.start', sessionId: C_CHANGELOG, blockId: 'orch-changelog-1', tool: 'Read', summary: 'docs/api/v0.46.md' },
    { type: 'tool.done', sessionId: C_CHANGELOG, blockId: 'orch-changelog-1', meta: '176 lines' },
    { type: 'tool.start', sessionId: C_CHANGELOG, blockId: 'orch-changelog-2', tool: 'Edit', summary: 'docs/api/v0.47.md' },
    { type: 'tool.done', sessionId: C_CHANGELOG, blockId: 'orch-changelog-2', meta: '+34 −19' },
    { type: 'tool.start', sessionId: C_CHANGELOG, blockId: 'orch-changelog-live', tool: 'Edit', summary: 'CHANGELOG.md' },
    { type: 'session.status', sessionId: C_INFRA, status: 'running' },
    { type: 'tool.start', sessionId: C_INFRA, blockId: 'orch-infra-1', tool: 'Read', summary: 'queue/main.tf' },
    { type: 'tool.done', sessionId: C_INFRA, blockId: 'orch-infra-1', meta: '88 lines' },
    { type: 'tool.start', sessionId: C_INFRA, blockId: 'orch-infra-live', tool: 'Bash', summary: 'terraform plan' },
    ...largeSignals(st.largeAskOpen),
    ...orchestratorAgents().map((agent): SessionEvent => ({ type: 'agent.update', agent })),
  ];
  if (st.askOpen) {
    out.push({ type: 'session.status', sessionId: C_DEPS, status: 'awaiting_approval' });
    out.push({ type: 'permission.asked', sessionId: C_DEPS, blockId: ASK_BLOCK, ask: DEPS_ASK });
  }
  return out;
}

/** When the children's turns and waits started, by the clocks the app keeps (rosterStore). */
export function orchestratorClocks(): { running: [SessionId, number][]; waiting: [SessionId, number][] } {
  const large = largeClocks();
  return {
    running: [[C_CHANGELOG, T0 - 252_000], [C_INFRA, T0 - 48_000], ...large.running],
    waiting: [[C_DEPS, T0 - 125_000], ...large.waiting],
  };
}

export function orchestratorAgents(): AgentInfo[] {
  return fleetAgents(C_CHANGELOG);
}

const err = (code: 'ORCH_NOT_ORCHESTRATOR' | 'ORCH_REQUEST_NOT_PENDING' | 'ORCH_STEP_NOT_QUEUED', message: string): Result<never> => ({
  ok: false,
  error: { code, message },
});

/** `projectName`/`modelLabel` back onto an edited step. */
function labelled(s: Omit<PlanStep, 'projectName' | 'modelLabel'>): PlanStep {
  const project = PROJECTS.find((p) => p.id === s.projectId);
  const model = MODELS.find((m) => m.id === s.modelId);
  return { ...s, projectName: project?.name ?? s.projectId, modelLabel: model?.label ?? s.modelId };
}

function recount(f: FleetState): void {
  const live = f.steps.filter((s) => s.state === 'active' || s.state === 'queued');
  f.meters = { ...f.meters, active: f.steps.filter((s) => s.state === 'active').length, sessions: live.length };
}

export interface OrchestratorDemoHost {
  addSession: (meta: SessionMeta) => void;
  emitSession: (e: SessionEvent) => void;
  emitOrchestrator: (e: OrchestratorEvent) => void;
}

/**
 * Answers every `orchestrator_*` command (and the few session/diff/conversation reads the
 * orchestrator fixtures own). `undefined` = not ours, fall through to demo.ts's router.
 */
export function routeOrchestrator(st: OrchestratorDemoState, host: OrchestratorDemoHost, cmd: string, a: Record<string, unknown> | undefined): unknown {
  const id = String(a?.orchestratorId ?? '');
  const fleetOf = (oid: string) => st.fleets.get(oid);
  const publish = (f: FleetState) => {
    const copy: FleetState = { ...f, steps: f.steps.map((s) => ({ ...s })), meters: { ...f.meters } };
    host.emitOrchestrator({ type: 'fleet.update', fleet: copy });
    return { ok: true, data: copy };
  };
  const byRequest = (requestId: string) => [...st.fleets.values()].find((f) => f.pending?.requestId === requestId);

  switch (cmd) {
    case 'orchestrator_fleet': {
      const f = fleetOf(id);
      return f ? { ok: true, data: { ...f, steps: f.steps.map((s) => ({ ...s })) } } : err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
    }
    case 'orchestrator_config': {
      const c = st.configs.get(id);
      return c ? { ok: true, data: c } : err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
    }
    case 'orchestrator_edit_plan': {
      const requestId = String(a?.requestId ?? '');
      const f = byRequest(requestId);
      if (!f?.pending) return err('ORCH_REQUEST_NOT_PENDING', 'This plan was already decided.');
      const steps = (a?.steps as Omit<PlanStep, 'projectName' | 'modelLabel'>[] | undefined) ?? [];
      const plan: SpawnPlan = { ...f.pending, steps: steps.map(labelled) };
      f.pending = plan;
      publish(f);
      return { ok: true, data: plan };
    }
    case 'orchestrator_decide': {
      const requestId = String(a?.requestId ?? '');
      const f = byRequest(requestId);
      if (!f?.pending) return err('ORCH_REQUEST_NOT_PENDING', 'This plan was already decided.');
      const plan = f.pending;
      delete f.pending;
      if (a?.decision === 'deny') {
        publish(f);
        return { ok: true, data: { requestId, state: 'denied', reason: typeof a?.reason === 'string' ? a.reason : undefined } };
      }
      plan.steps.forEach((s, i) => {
        f.steps.push({ key: key(requestId, i + 1), requestId, index: i + 1, step: s, state: 'queued', afterKeys: s.after.map((n) => key(requestId, n)) });
      });
      recount(f);
      publish(f);
      return { ok: true, data: { requestId, state: 'accepted', steps: plan.steps.map((s) => ({ name: s.name, queued: true })) } };
    }
    // jira-epic-cohorte FR-43a: Retry relaunches a failed ticket's drive; the projection makes it active.
    case 'orchestrator_retry_step': {
      const f = fleetOf(id);
      if (!f) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      const s = f.steps.find((x) => x.key === a?.stepKey);
      if (!s?.step.ticket || s.state !== 'failed' || s.cohorte?.phase !== 'failed') return { ok: false, error: { code: 'ORCH_STEP_NOT_FAILED', message: 'nothing to retry' } };
      s.state = 'active';
      delete s.error;
      delete s.endedAt;
      s.cohorte = { ...s.cohorte, phase: 'autopilot' };
      recount(f);
      return publish(f);
    }
    case 'orchestrator_start_now':
    case 'orchestrator_drop_step': {
      const f = fleetOf(id);
      if (!f) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      const s = f.steps.find((x) => x.key === a?.stepKey);
      // jira-epic-cohorte FR-43: the core refuses an unmerged start without the acknowledgement.
      const unmerged = s?.step.ticket && s.afterKeys.some((k) => f.steps.find((x) => x.key === k)?.state !== 'done');
      if (cmd === 'orchestrator_start_now' && unmerged && a?.acknowledgeUnmerged !== true) {
        return { ok: false, error: { code: 'ORCH_STEP_HELD', message: 'a ticket it depends on is not merged', detail: { hold: 'unmergedDependency' } } };
      }
      if (cmd === 'orchestrator_start_now' && s?.step.ticket && unmerged) {
        s.step = { ...s.step, ticket: { ...s.step.ticket, startedWithout: s.afterKeys.filter((k) => f.steps.find((x) => x.key === k)?.state !== 'done') } };
      }
      const droppable = cmd === 'orchestrator_drop_step' && s?.state === 'failed';
      if (!s || (s.state !== 'queued' && !droppable)) return err('ORCH_STEP_NOT_QUEUED', 'That step is no longer queued.');
      s.state = cmd === 'orchestrator_start_now' ? 'active' : 'dropped';
      recount(f);
      return publish(f);
    }
    case 'orchestrator_set_paused': {
      const f = fleetOf(id);
      if (!f) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      f.paused = Boolean(a?.paused);
      return publish(f);
    }
    case 'orchestrator_stop_all': {
      const f = fleetOf(id);
      if (!f) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      for (const s of f.steps) if (s.state === 'queued') s.state = 'dropped';
      f.paused = true;
      recount(f);
      return publish(f);
    }
    case 'orchestrator_set_limits': {
      const f = fleetOf(id);
      const c = st.configs.get(id);
      if (!f || !c) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      const limits = a?.limits as OrchestratorConfig['limits'];
      st.configs.set(id, { ...c, limits });
      f.meters = { ...f.meters, maxParallel: limits.maxParallel, maxSessions: limits.maxSessions, tokenBudget: limits.tokenBudget };
      return publish(f);
    }
    case 'orchestrator_create': {
      const input = a as unknown as OrchestratorCreateInput;
      const newId = `sess-orch-${Date.now().toString(36)}`;
      const model = MODELS.find((m) => m.id === input.session.modelId) ?? OPUS;
      const meta: SessionMeta = {
        ...ORCH_BASE,
        id: newId,
        name: input.name,
        cwd: `~/.francois/orchestrators/${input.name}`,
        status: 'idle',
        model,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
        orchestrator: { scope: [...input.config.scope] },
      };
      st.configs.set(newId, input.config);
      st.fleets.set(newId, {
        orchestratorId: newId,
        paused: false,
        steps: [],
        meters: { active: 0, maxParallel: input.config.limits.maxParallel, sessions: 0, maxSessions: input.config.limits.maxSessions, tokensUsed: 0, tokensPartial: false, tokenBudget: input.config.limits.tokenBudget },
      });
      host.addSession(meta);
      host.emitSession({ type: 'session.meta', meta: { ...meta } });
      return { ok: true, data: { ...meta } };
    }

    // ---- reads the orchestrator fixtures own ----
    case 'conversation_get_transcript': {
      const blocks = orchestratorTranscript(String(a?.sessionId ?? ''));
      return blocks ? { ok: true, data: { blocks, hasMore: false } } : undefined;
    }
    case 'conversation_step_detail': {
      const d = orchestratorStepDetail(String(a?.sessionId ?? ''), String(a?.blockId ?? ''));
      return d ? { ok: true, data: d } : undefined;
    }
    case 'diff_get_summary': {
      const d = ORCH_DIFF[String(a?.sessionId ?? '')] ?? largeDiff(String(a?.sessionId ?? ''));
      return d ? { ok: true, data: d } : undefined;
    }
    case 'permissions_decide': {
      const large = a?.sessionId === LARGE_ASKER && st.largeAskOpen;
      if (!large && (a?.sessionId !== C_DEPS || !st.askOpen)) return undefined;
      if (large) st.largeAskOpen = false;
      else st.askOpen = false;
      const asker = large ? LARGE_ASKER : C_DEPS;
      const allowed = a?.decision !== 'deny';
      host.emitSession({ type: 'permission.resolved', sessionId: asker, blockId: large ? LARGE_ASK_BLOCK : ASK_BLOCK, state: allowed ? 'allowed' : 'denied' });
      host.emitSession({ type: 'session.status', sessionId: asker, status: 'running' });
      return { ok: true, data: null };
    }
    default:
      return undefined;
  }
}
