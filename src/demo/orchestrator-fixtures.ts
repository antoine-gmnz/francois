// Demo orchestrators — two Orchestrator sessions for capturing the orchestrator UI (specs/orchestrator.md).
//
//   A `release-0.47`  conducting a fleet of five steps: one running child with a tool in flight,
//                     one parked on an approval, one done, one failed step, one queued on two others.
//   B `docs-sweep`    holding a pending plan (four steps, one `after: [1, 2]`), nothing accepted yet.
//
// Same rules as fixtures.ts: everything at module scope is a literal or a spread — no top-level
// call — so Rollup can drop the module from a shipped bundle (scripts/capture/no-demo.test.mjs).
// The mutable state lives in `orchestratorDemoState()`, built by demo.ts's start().

import type { BlockId, PermissionAsk, Result, SessionEvent, SessionId, SessionMeta } from '../../contract/common';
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
import { HAIKU, MODELS, OPUS, PROJECTS, PROJECT_INFRA, PROJECT_LEDGER, PROJECT_ORBIT, SONNET, T0 } from './fixtures';

const MIN = 60_000;

export const ORCH_RELEASE = 'sess-orch-release';
export const ORCH_DOCS = 'sess-orch-docs';

const C_CHANGELOG = 'sess-orch-changelog';
const C_DEPS = 'sess-orch-deps-bump';
const C_LEDGER = 'sess-orch-ledger-notes';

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
    startedAt: T0 - 46 * MIN,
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
    startedAt: T0 - 21 * MIN,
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
    startedAt: T0 - 21 * MIN,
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
    startedAt: T0 - 21 * MIN,
    lastActivityAt: T0 - 8 * MIN,
    parentId: ORCH_RELEASE,
    worktree: worktree('ledger', 'release/ledger-notes'),
  },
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
  { name: 'infra-tag', task: 'Prepare the 0.47 image tags in the infra manifests.', projectId: PROJECT_INFRA, projectName: 'infra', modelId: HAIKU.id, modelLabel: HAIKU.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/infra-tag', baseRef: 'origin/main', after: [] },
  { name: 'release-notes', task: 'Assemble the public release notes from the changelog and the dependency bump.', projectId: PROJECT_ORBIT, projectName: 'orbit', modelId: OPUS.id, modelLabel: OPUS.label, permissionMode: 'acceptEdits', worktree: true, branch: 'release/notes', baseRef: 'origin/main', after: [1, 2] },
];
}

const key = (requestId: string, index: number) => `${requestId}:${index}`;

function releaseFleetSteps(): FleetStep[] {
  const RELEASE_STEPS = releaseSteps();
  return [
  { key: key(REQ_RELEASE, 1), requestId: REQ_RELEASE, index: 1, step: RELEASE_STEPS[0], state: 'active', sessionId: C_CHANGELOG, afterKeys: [] },
  { key: key(REQ_RELEASE, 2), requestId: REQ_RELEASE, index: 2, step: RELEASE_STEPS[1], state: 'active', sessionId: C_DEPS, afterKeys: [] },
  { key: key(REQ_RELEASE, 3), requestId: REQ_RELEASE, index: 3, step: RELEASE_STEPS[2], state: 'done', sessionId: C_LEDGER, afterKeys: [], endedAt: T0 - 8 * MIN },
  {
    key: key(REQ_RELEASE, 4),
    requestId: REQ_RELEASE,
    index: 4,
    step: RELEASE_STEPS[3],
    state: 'failed',
    endedAt: T0 - 21 * MIN,
    afterKeys: [],
    error: { code: 'WORKTREE_CREATE_FAILED', message: "git worktree add failed: 'release/infra-tag' already exists on the remote" },
  },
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
  childDefaults: { permissionMode: 'acceptEdits', worktree: true, allowGit: false },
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
      { kind: 'user', blockId: 'orch-a-u1', at: T0 - 46 * MIN, isStreaming: false, text: 'Cut release 0.47 across orbit, ledger and infra: changelog, dependency bump, ledger notes, image tags, then the public release notes.' },
      say('orch-a-a1', T0 - 45 * MIN, 'Five pieces of work, two of them independent of everything else. I will run the changelog and the bump in parallel, the ledger notes and the infra tags beside them, and hold the public notes until the first two land.'),
      tool('orch-a-t1', T0 - 44 * MIN, 'Bash', 'git log v0.46..main --oneline | wc -l', '87 lines'),
      tool(SPAWN_ROW_A, T0 - 22 * MIN, 'Bash', 'francois session spawn --parent release-0.47 --worktree ×5', '6 lines', true),
      say('orch-a-a2', T0 - 21 * MIN, 'Plan accepted. Four sessions started; release-notes waits on api-changelog and deps-bump. infra-tag could not get its worktree — the branch already exists on the remote.'),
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
      { kind: 'user', blockId: 'orch-ledger-u1', at: T0 - 21 * MIN, isStreaming: false, text: 'Draft the ledger release notes for the 0.47 consumer changes.' },
      tool('orch-ledger-t1', T0 - 12 * MIN, 'Write', 'RELEASE_NOTES.md', '+41'),
      say('orch-ledger-a1', T0 - 8 * MIN, 'Release notes drafted, with a migration note for the renamed consumer.'),
    ];
  }
  return null;
}

export function orchestratorStepDetail(sessionId: SessionId, blockId: BlockId): StepDetail | null {
  const rows: Record<string, { command: string; text: string }> = {
    [SPAWN_ROW_A]: {
      command: 'francois session spawn --parent release-0.47 --worktree --plan release.json',
      text: `request ${REQ_RELEASE} accepted\n  1 api-changelog  started\n  2 deps-bump      started\n  3 ledger-notes   started\n  4 infra-tag      failed: worktree\n  5 release-notes  queued (after 1, 2)\n`,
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
}

/** Built by demo.ts's start() — never at module scope. */
export function orchestratorDemoState(): OrchestratorDemoState {
  const releaseFleet: FleetState = {
    orchestratorId: ORCH_RELEASE,
    paused: false,
    steps: releaseFleetSteps(),
    meters: { active: 2, maxParallel: 4, sessions: 4, maxSessions: 8, tokensUsed: 1_240_000, tokensPartial: true, tokenBudget: 3_000_000 },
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
    ]),
    configs: new Map([
      [ORCH_RELEASE, { ...CONFIG_BASE, goal: 'Cut release 0.47 across orbit, ledger and infra.', scope: [PROJECT_ORBIT, PROJECT_LEDGER, PROJECT_INFRA] }],
      [ORCH_DOCS, { ...CONFIG_BASE, goal: 'Sweep the docs: API reference, SDK guides, ledger README, index.', scope: [PROJECT_ORBIT, PROJECT_LEDGER] }],
    ]),
    askOpen: true,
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
  ];
  if (st.askOpen) {
    out.push({ type: 'session.status', sessionId: C_DEPS, status: 'awaiting_approval' });
    out.push({ type: 'permission.asked', sessionId: C_DEPS, blockId: ASK_BLOCK, ask: DEPS_ASK });
  }
  return out;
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
    case 'orchestrator_start_now':
    case 'orchestrator_drop_step': {
      const f = fleetOf(id);
      if (!f) return err('ORCH_NOT_ORCHESTRATOR', 'Not an orchestrator session.');
      const s = f.steps.find((x) => x.key === a?.stepKey);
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
      const d = ORCH_DIFF[String(a?.sessionId ?? '')];
      return d ? { ok: true, data: d } : undefined;
    }
    case 'permissions_decide': {
      if (a?.sessionId !== C_DEPS || !st.askOpen) return undefined;
      st.askOpen = false;
      const allowed = a?.decision !== 'deny';
      host.emitSession({ type: 'permission.resolved', sessionId: C_DEPS, blockId: ASK_BLOCK, state: allowed ? 'allowed' : 'denied' });
      host.emitSession({ type: 'session.status', sessionId: C_DEPS, status: 'running' });
      return { ok: true, data: null };
    }
    default:
      return undefined;
  }
}
