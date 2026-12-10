import { beforeEach, expect, it, vi } from 'vitest';
const { invokeMock, listenMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), listenMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));
import type { FleetState, OrchestratorEvent } from '../../contract/orchestrator';
import {
  onOrchestratorEvent,
  orchestratorConfig,
  orchestratorCreate,
  orchestratorDecide,
  orchestratorDropStep,
  orchestratorEditPlan,
  orchestratorFleet,
  orchestratorSetLimits,
  orchestratorSetPaused,
  orchestratorStartNow,
  orchestratorStopAll,
} from './api';

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ ok: true, data: null });
});

const id = { orchestratorId: 'o1' };
const step = { orchestratorId: 'o1', stepKey: 'r1:1' };
const limits = { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 };

it.each([
  ['orchestrator_config', () => orchestratorConfig(id), id],
  ['orchestrator_fleet', () => orchestratorFleet(id), id],
  ['orchestrator_edit_plan', () => orchestratorEditPlan({ requestId: 'r1', steps: [] }), { requestId: 'r1', steps: [] }],
  ['orchestrator_decide', () => orchestratorDecide({ requestId: 'r1', decision: 'deny', reason: 'no' }), { requestId: 'r1', decision: 'deny', reason: 'no' }],
  ['orchestrator_start_now', () => orchestratorStartNow(step), step],
  ['orchestrator_drop_step', () => orchestratorDropStep(step), step],
  ['orchestrator_set_paused', () => orchestratorSetPaused({ ...id, paused: true }), { ...id, paused: true }],
  ['orchestrator_stop_all', () => orchestratorStopAll(id), id],
  ['orchestrator_set_limits', () => orchestratorSetLimits({ ...id, limits }), { ...id, limits }],
] as const)('%s receives the contract payload as flat args', async (cmd, call, args) => {
  await call();
  expect(invokeMock).toHaveBeenCalledWith(cmd, args);
});

it('orchestrator_create passes { name, session, config } flat and resolves the Result untouched', async () => {
  const input = {
    name: 'conductor',
    session: { modelId: 'claude-opus-5-5' },
    config: {
      goal: 'ship it',
      scope: ['p1'],
      limits,
      childDefaults: { permissionMode: 'acceptEdits' as const, worktree: true, allowGit: false },
      askBeforeSpawning: true,
    },
  };
  const res = { ok: false, error: { code: 'INVALID_INPUT', message: 'x', detail: { field: 'name' } } };
  invokeMock.mockResolvedValue(res);
  await expect(orchestratorCreate(input)).resolves.toEqual(res);
  expect(invokeMock).toHaveBeenCalledWith('orchestrator_create', input);
});

it('onOrchestratorEvent listens on francois://orchestrator/event and unwraps the payload', async () => {
  let handler: ((e: { payload: OrchestratorEvent }) => void) | undefined;
  listenMock.mockImplementation((channel: string, cb: (e: { payload: OrchestratorEvent }) => void) => {
    if (channel === 'francois://orchestrator/event') handler = cb;
    return Promise.resolve(() => {});
  });
  const seen: OrchestratorEvent[] = [];
  await onOrchestratorEvent((e) => seen.push(e));
  const fleet: FleetState = {
    orchestratorId: 'o1',
    paused: true,
    steps: [],
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000 },
  };
  handler?.({ payload: { type: 'fleet.update', fleet } });
  expect(seen).toEqual([{ type: 'fleet.update', fleet }]);
});
