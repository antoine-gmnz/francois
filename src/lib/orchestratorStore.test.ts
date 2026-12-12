// orchestrator §6 (Frontend) — the orchestratorStore: latest FleetState + config per orchestrator
// id, hydrated by orchestrator_fleet / orchestrator_config and kept current by fleet.update.

import { describe, expect, it, vi } from 'vitest';
import type { Result, SessionMeta } from '../../contract/common';
import type { FleetState, OrchestratorConfig } from '../../contract/orchestrator';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { createOrchestratorStore, DECIDED_CAP, orchestratorSyncPlan, type OrchestratorFetchers } from './orchestratorStore';

function fleet(id: string, over: Partial<FleetState> = {}): FleetState {
  return {
    orchestratorId: id,
    paused: false,
    steps: [],
    meters: { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000 },
    ...over,
  };
}

const config: OrchestratorConfig = {
  goal: 'ship it',
  scope: ['p1'],
  limits: { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 },
  childDefaults: { permissionMode: 'acceptEdits', worktree: true, allowGit: false },
  askBeforeSpawning: true,
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function fetchers(over: Partial<OrchestratorFetchers> = {}): OrchestratorFetchers {
  return {
    fleet: vi.fn(async ({ orchestratorId }) => ({ ok: true, data: fleet(orchestratorId) }) as Result<FleetState>),
    config: vi.fn(async () => ({ ok: true, data: config }) as Result<OrchestratorConfig>),
    ...over,
  };
}

describe('orchestratorStore', () => {
  it('keeps what the user did to a Fleet pane until its session goes', () => {
    const store = createOrchestratorStore(fetchers());
    store.getState().setFleetView('o1', { doneOpen: true });
    store.getState().setFleetView('o1', { timelineTop: 52 });
    store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1') });
    expect(store.getState().fleetViews).toEqual({ o1: { doneOpen: true, timelineTop: 52 } });
    store.getState().forget('o1');
    expect(store.getState().fleetViews).toEqual({});
  });

  it('hydrate stores the fleet and the config', async () => {
    const api = fetchers();
    const store = createOrchestratorStore(api);
    await store.getState().hydrate('o1');
    expect(store.getState().fleets.o1).toEqual(fleet('o1'));
    expect(store.getState().configs.o1).toEqual(config);
  });

  it('fetches the config once per id, the fleet on every hydrate (session switch)', async () => {
    const api = fetchers();
    const store = createOrchestratorStore(api);
    await store.getState().hydrate('o1');
    await store.getState().hydrate('o1');
    expect(api.config).toHaveBeenCalledTimes(1);
    expect(api.fleet).toHaveBeenCalledTimes(2);
  });

  it('applyEvent stores the fleet, for an id never hydrated too', () => {
    const store = createOrchestratorStore(fetchers());
    store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o9', { paused: true }) });
    expect(store.getState().fleets.o9?.paused).toBe(true);
  });

  it('a fleet.update landing while a hydrate is in flight is not overwritten by the older fetch', async () => {
    const pending = deferred<Result<FleetState>>();
    const store = createOrchestratorStore(fetchers({ fleet: vi.fn(() => pending.promise) }));
    const hydrating = store.getState().hydrate('o1');
    store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { paused: true }) });
    pending.resolve({ ok: true, data: fleet('o1', { paused: false }) });
    await hydrating;
    expect(store.getState().fleets.o1?.paused).toBe(true);
  });

  it('a failed fetch leaves the store as it was', async () => {
    const store = createOrchestratorStore(
      fetchers({
        fleet: vi.fn(async () => ({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'gone' } }) as Result<FleetState>),
        config: vi.fn(async () => ({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'gone' } }) as Result<OrchestratorConfig>),
      }),
    );
    await store.getState().hydrate('o1');
    expect(store.getState().fleets.o1).toBeUndefined();
    expect(store.getState().configs.o1).toBeUndefined();
  });

  it('a failed config fetch is retried by the next hydrate', async () => {
    const config1 = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL', message: 'x' } })
      .mockResolvedValueOnce({ ok: true, data: config });
    const store = createOrchestratorStore(fetchers({ config: config1 }));
    await store.getState().hydrate('o1');
    await store.getState().hydrate('o1');
    expect(config1).toHaveBeenCalledTimes(2);
    expect(store.getState().configs.o1).toEqual(config);
  });

  it('forget drops the id, and a fetch that lands afterwards does not resurrect it', async () => {
    const pending = deferred<Result<FleetState>>();
    const store = createOrchestratorStore(fetchers({ fleet: vi.fn(() => pending.promise) }));
    const hydrating = store.getState().hydrate('o1');
    store.getState().forget('o1');
    pending.resolve({ ok: true, data: fleet('o1') });
    await hydrating;
    expect(store.getState().fleets.o1).toBeUndefined();
    expect(store.getState().configs.o1).toBeUndefined();
  });

  it('runFleetCommand writes the FleetState a command returns and passes the result through', async () => {
    const store = createOrchestratorStore(fetchers());
    const res = await store.getState().runFleetCommand('o1', async () => ({ ok: true, data: fleet('o1', { paused: true }) }));
    expect(res.ok).toBe(true);
    expect(store.getState().fleets.o1?.paused).toBe(true);
  });

  it('runFleetCommand never overwrites a fleet.update that landed while the command was in flight', async () => {
    const pending = deferred<Result<FleetState>>();
    const store = createOrchestratorStore(fetchers());
    const running = store.getState().runFleetCommand('o1', () => pending.promise);
    store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { paused: false, steps: [] }) });
    pending.resolve({ ok: true, data: fleet('o1', { paused: true }) });
    await running;
    expect(store.getState().fleets.o1?.paused).toBe(false);
  });

  it('runFleetCommand leaves the store alone on a refusal, a rejection or a forgotten id', async () => {
    const store = createOrchestratorStore(fetchers());
    const refused = await store.getState().runFleetCommand('o1', async () => ({ ok: false, error: { code: 'ORCH_LIMIT_REACHED', message: 'x' } }));
    expect(refused.ok).toBe(false);
    const thrown = await store.getState().runFleetCommand('o1', () => Promise.reject(new Error('no core')));
    expect(thrown.ok).toBe(false);
    expect(store.getState().fleets.o1).toBeUndefined();

    const pending = deferred<Result<FleetState>>();
    const running = store.getState().runFleetCommand('o2', () => pending.promise);
    store.getState().forget('o2');
    pending.resolve({ ok: true, data: fleet('o2') });
    await running;
    expect(store.getState().fleets.o2).toBeUndefined();
  });

  describe('decided requests never come back (a stale fleet.update)', () => {
    const plan = (requestId: string) => ({ requestId, orchestratorId: 'o1', createdAt: 0, steps: [], argv: '' });

    it('markDecided strips the stored pending of that request at once', () => {
      const store = createOrchestratorStore(fetchers());
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan('r1') }) });
      store.getState().markDecided('o1', 'r1');
      expect(store.getState().fleets.o1?.pending).toBeUndefined();
    });

    it('a later fleet.update carrying the decided request has its pending stripped', () => {
      const store = createOrchestratorStore(fetchers());
      store.getState().markDecided('o1', 'r1');
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan('r1'), paused: true }) });
      expect(store.getState().fleets.o1?.pending).toBeUndefined();
      expect(store.getState().fleets.o1?.paused).toBe(true);
    });

    it('a new request still comes through', () => {
      const store = createOrchestratorStore(fetchers());
      store.getState().markDecided('o1', 'r1');
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan('r2') }) });
      expect(store.getState().fleets.o1?.pending?.requestId).toBe('r2');
    });

    it('hydrate and runFleetCommand strip it too', async () => {
      const api = fetchers({ fleet: vi.fn(async () => ({ ok: true, data: fleet('o1', { pending: plan('r1') }) }) as Result<FleetState>) });
      const store = createOrchestratorStore(api);
      store.getState().markDecided('o1', 'r1');
      await store.getState().hydrate('o1');
      expect(store.getState().fleets.o1?.pending).toBeUndefined();
      await store.getState().runFleetCommand('o1', async () => ({ ok: true, data: fleet('o1', { pending: plan('r1') }) }));
      expect(store.getState().fleets.o1?.pending).toBeUndefined();
    });

    it('forget drops what was decided for the id', () => {
      const store = createOrchestratorStore(fetchers());
      store.getState().markDecided('o1', 'r1');
      store.getState().forget('o1');
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan('r1') }) });
      expect(store.getState().fleets.o1?.pending?.requestId).toBe('r1');
    });

    it('remembers a bounded number of requests per orchestrator', () => {
      const store = createOrchestratorStore(fetchers());
      for (let i = 0; i <= DECIDED_CAP; i++) store.getState().markDecided('o1', `r${i}`);
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan('r0') }) });
      expect(store.getState().fleets.o1?.pending?.requestId).toBe('r0');
      store.getState().applyEvent({ type: 'fleet.update', fleet: fleet('o1', { pending: plan(`r${DECIDED_CAP}`) }) });
      expect(store.getState().fleets.o1?.pending).toBeUndefined();
    });
  });

  it('forget on an unknown id is a no-op that keeps the same state object', () => {
    const store = createOrchestratorStore(fetchers());
    const before = store.getState().fleets;
    store.getState().forget('nope');
    expect(store.getState().fleets).toBe(before);
  });
});

describe('orchestratorSyncPlan', () => {
  const s = (id: string, orchestrator = false) =>
    ({ id, orchestrator: orchestrator ? { scope: [] } : undefined }) as unknown as SessionMeta;

  it('hydrates orchestrators not yet known and forgets known ids that left the list', () => {
    const plan = orchestratorSyncPlan([s('o1', true), s('o2', true), s('c1')], new Set(['o2', 'gone']));
    expect(plan).toEqual({ hydrate: ['o1'], forget: ['gone'] });
  });

  it('never hydrates an ordinary session', () => {
    expect(orchestratorSyncPlan([s('c1'), s('c2')], new Set())).toEqual({ hydrate: [], forget: [] });
  });
});
