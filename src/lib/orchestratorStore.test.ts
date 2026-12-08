// orchestrator-session §6 — the frontend mirror of each orchestrator's state,
// keyed by session id: `orchestrator_get` on first view (ensure), then every
// `orchestrator.update` from the single event router (apply).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrchestratorState } from '../../contract/orchestrator-session';

const get = vi.fn();
vi.mock('./api', () => ({ orchestratorGet: (id: string) => get(id) }));

function state(sessionId: string, over: Partial<OrchestratorState> = {}): OrchestratorState {
  return { sessionId, plan: null, paused: false, tokensUsed: 0, tokensPartial: false, budgetReached: false, spawnedTotal: 0, liveChildren: 0, ...over };
}

beforeEach(async () => {
  get.mockReset();
  const { useOrchestratorStore } = await import('./orchestratorStore');
  useOrchestratorStore.getState().reset();
});

describe('orchestratorStore', () => {
  it('apply stores the state under its session id', async () => {
    const { useOrchestratorStore } = await import('./orchestratorStore');
    useOrchestratorStore.getState().apply(state('o1', { tokensUsed: 5 }));
    expect(useOrchestratorStore.getState().byId.o1?.tokensUsed).toBe(5);
  });

  it('ensure fetches once and stores the result', async () => {
    const { useOrchestratorStore } = await import('./orchestratorStore');
    get.mockResolvedValue({ ok: true, data: state('o1', { paused: true }) });
    await Promise.all([useOrchestratorStore.getState().ensure('o1'), useOrchestratorStore.getState().ensure('o1')]);
    await useOrchestratorStore.getState().ensure('o1');
    expect(get).toHaveBeenCalledTimes(1);
    expect(useOrchestratorStore.getState().byId.o1?.paused).toBe(true);
  });

  it('an update that lands while the fetch is in flight wins over the fetched snapshot', async () => {
    const { useOrchestratorStore } = await import('./orchestratorStore');
    let resolve!: (v: unknown) => void;
    get.mockReturnValue(new Promise((r) => (resolve = r)));
    const pending = useOrchestratorStore.getState().ensure('o1');
    useOrchestratorStore.getState().apply(state('o1', { tokensUsed: 99 }));
    resolve({ ok: true, data: state('o1', { tokensUsed: 1 }) });
    await pending;
    expect(useOrchestratorStore.getState().byId.o1?.tokensUsed).toBe(99);
  });

  it('a failed fetch records the error and may be retried', async () => {
    const { useOrchestratorStore } = await import('./orchestratorStore');
    get.mockResolvedValueOnce({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'gone' } });
    await useOrchestratorStore.getState().ensure('o1');
    expect(useOrchestratorStore.getState().errors.o1).toBe('gone');
    get.mockResolvedValueOnce({ ok: true, data: state('o1') });
    await useOrchestratorStore.getState().ensure('o1');
    expect(get).toHaveBeenCalledTimes(2);
    expect(useOrchestratorStore.getState().errors.o1).toBeUndefined();
  });

  it('drop forgets a removed orchestrator', async () => {
    const { useOrchestratorStore } = await import('./orchestratorStore');
    useOrchestratorStore.getState().apply(state('o1'));
    useOrchestratorStore.getState().drop('o1');
    expect(useOrchestratorStore.getState().byId.o1).toBeUndefined();
  });
});
