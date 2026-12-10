// orchestrator FR-21 / §6 — the ONE app-wide subscriber to francois://orchestrator/event. It
// feeds the orchestratorStore and the notification/audio trigger source; it also keeps the store
// hydrated for every orchestrator session in the list.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../../contract/common';
import type { FleetState, OrchestratorEvent } from '../../contract/orchestrator';

const { invokeMock, listenMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), listenMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

const tick = () => new Promise((r) => setTimeout(r, 0));

function fleet(orchestratorId: string, over: Partial<FleetState> = {}): FleetState {
  return {
    orchestratorId,
    paused: false,
    steps: [],
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 1 },
    ...over,
  };
}

const orch = (id: string) => ({ id, name: id, status: 'idle', orchestrator: { scope: [] } }) as unknown as SessionMeta;

let handler: ((e: { payload: OrchestratorEvent }) => void) | undefined;

beforeEach(() => {
  vi.resetModules();
  handler = undefined;
  listenMock.mockReset().mockImplementation((channel: string, cb: (e: { payload: OrchestratorEvent }) => void) => {
    if (channel === 'francois://orchestrator/event') handler = cb;
    return Promise.resolve(vi.fn());
  });
  invokeMock.mockReset().mockImplementation((cmd: string, args: { orchestratorId: string }) => {
    if (cmd === 'orchestrator_fleet') return Promise.resolve({ ok: true, data: fleet(args.orchestratorId) });
    if (cmd === 'orchestrator_config') return Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: 'x' } });
    return Promise.resolve({ ok: true, data: [] });
  });
});

describe('initOrchestratorFeed', () => {
  it('subscribes exactly once however many times it is called', async () => {
    const { initOrchestratorFeed } = await import('./orchestrator-feed');
    initOrchestratorFeed();
    initOrchestratorFeed();
    await tick();
    expect(listenMock.mock.calls.filter((c) => c[0] === 'francois://orchestrator/event')).toHaveLength(1);
  });

  it('feeds every fleet.update to the store and to the trigger source', async () => {
    const { initOrchestratorFeed } = await import('./orchestrator-feed');
    const { useOrchestratorStore } = await import('../lib/orchestratorStore');
    const { registerTriggerSink } = await import('../features/notifications/trigger');
    const sink = vi.fn();
    registerTriggerSink(sink);
    initOrchestratorFeed();
    await tick();
    const pending = { requestId: 'r1', orchestratorId: 'o1', createdAt: 0, argv: '', steps: [] };
    handler?.({ payload: { type: 'fleet.update', fleet: fleet('o1', { pending }) } });
    expect(useOrchestratorStore.getState().fleets.o1?.pending?.requestId).toBe('r1');
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ class: 'attention', sessionId: 'o1' }));
  });

  it('hydrates orchestrators already in the list, those that join later, and forgets removed ones', async () => {
    const { initOrchestratorFeed } = await import('./orchestrator-feed');
    const { useOrchestratorStore } = await import('../lib/orchestratorStore');
    const { useStore } = await import('../lib/store');
    useStore.getState().setSessions([orch('o1')]);
    initOrchestratorFeed();
    await tick();
    expect(useOrchestratorStore.getState().fleets.o1).toBeDefined();

    useStore.getState().setSessions([orch('o1'), orch('o2')]);
    await tick();
    expect(useOrchestratorStore.getState().fleets.o2).toBeDefined();

    useStore.getState().setSessions([orch('o2')]);
    await tick();
    expect(useOrchestratorStore.getState().fleets.o1).toBeUndefined();
  });

  it('re-fetches the fleet when you switch onto an orchestrator', async () => {
    const { initOrchestratorFeed } = await import('./orchestrator-feed');
    const { useStore } = await import('../lib/store');
    useStore.getState().setSessions([orch('o1')]);
    initOrchestratorFeed();
    await tick();
    const before = invokeMock.mock.calls.filter((c) => c[0] === 'orchestrator_fleet').length;
    useStore.getState().setActiveSessionId('o1');
    await tick();
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'orchestrator_fleet').length).toBe(before + 1);
  });
});
