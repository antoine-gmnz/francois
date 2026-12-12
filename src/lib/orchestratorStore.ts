// orchestrator §6 (Frontend): the orchestratorStore, keyed by orchestrator session id — the latest
// FleetState and the OrchestratorConfig (fetched once). Hydrated with orchestrator_fleet on
// session switch and at boot for every orchestrator in the list (src/app/orchestrator-feed.ts
// drives both), and kept current by `fleet.update` from the app's ONE subscriber to
// francois://orchestrator/event (same module). No component listens on its own.
//
// Child live state (status, diff, context, tool in flight) stays in the sessions store and is
// never copied here — selectors join the two (orchestrator-attention.ts, the roster placement).
//
// A request the user decided (approve/deny answered ok, or `ORCH_REQUEST_NOT_PENDING`) is
// remembered per orchestrator (`markDecided`, the newest DECIDED_CAP, dropped by `forget`), and a
// `pending` naming it is stripped from every later write — the core emits `fleet.update` outside
// its gate lock, so a stale one could otherwise resurrect a plan already decided.
//
// A standalone zustand store, like notificationsStore: only the roster, the orchestrator pane
// and the feed read it, so it does not join the composition-root `useStore`.

import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { Result, SessionId, SessionMeta } from '../../contract/common';
import type { FleetState, OrchestratorConfig, OrchestratorEvent, OrchestratorIdInput } from '../../contract/orchestrator';
import { orchestratorConfig, orchestratorFleet } from './api';

export interface OrchestratorFetchers {
  fleet: (input: OrchestratorIdInput) => Promise<Result<FleetState>>;
  config: (input: OrchestratorIdInput) => Promise<Result<OrchestratorConfig>>;
}

/** What the user did to an orchestrator's Fleet pane. Kept while its session is open, across remounts; never saved. */
export interface FleetView {
  /** The finished steps of a large plan are unfolded. */
  doneOpen: boolean;
  /** Where the user left the timeline, in px; null while it follows the live steps. */
  timelineTop: number | null;
}

/** Nothing folded out, nothing scrolled. */
export const FLEET_VIEW: FleetView = { doneOpen: false, timelineTop: null };

export interface OrchestratorStoreState {
  /** orchestrator id → its latest FleetState. */
  fleets: Readonly<Record<SessionId, FleetState>>;
  /** orchestrator id → its config, fetched once. */
  configs: Readonly<Record<SessionId, OrchestratorConfig>>;
  /** orchestrator id → what the user did to its Fleet pane; absent until they do something. */
  fleetViews: Readonly<Record<SessionId, FleetView>>;
  setFleetView: (id: SessionId, patch: Partial<FleetView>) => void;
  /** Fetches the fleet (every call) and the config (until one fetch succeeds). Never rejects. */
  hydrate: (id: SessionId) => Promise<void>;
  /** `fleet.update` — authoritative; accepted for ids never hydrated too. */
  applyEvent: (e: OrchestratorEvent) => void;
  /** The user's decision on `requestId` was accepted (or it was already decided): never show it pending again. */
  markDecided: (id: SessionId, requestId: string) => void;
  /** Drops everything held for `id` (the orchestrator left the session list). */
  forget: (id: SessionId) => void;
  /**
   * Runs a command that answers with the fleet (startNow, dropStep, setPaused, stopAll,
   * setLimits) and stores that answer — unless a `fleet.update` landed meanwhile (newer) or the
   * id was forgotten. Never rejects: a rejected call resolves to an INTERNAL error.
   */
  runFleetCommand: (id: SessionId, call: () => Promise<Result<FleetState>>) => Promise<Result<FleetState>>;
}

function without<T>(record: Readonly<Record<string, T>>, id: string): Readonly<Record<string, T>> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

/** How many decided request ids are remembered per orchestrator. */
export const DECIDED_CAP = 16;

export function createOrchestratorStore(api: OrchestratorFetchers): UseBoundStore<StoreApi<OrchestratorStoreState>> {
  // Per-id counters, outside the state (nothing renders them):
  // - `events` moves on every fleet.update, so a fetch that started before one never
  //   overwrites the newer state it carried;
  // - `lives` moves on forget, so a fetch that lands after it never resurrects the id.
  const events = new Map<SessionId, number>();
  const lives = new Map<SessionId, number>();
  const configInFlight = new Set<SessionId>();
  const decided = new Map<SessionId, string[]>();

  /** `fleet` without a `pending` the user already decided. */
  const clean = (fleet: FleetState): FleetState => {
    const id = fleet.pending?.requestId;
    if (id === undefined || !decided.get(fleet.orchestratorId)?.includes(id)) return fleet;
    const next = { ...fleet };
    delete next.pending;
    return next;
  };

  return create<OrchestratorStoreState>((set, get) => ({
    fleets: {},
    configs: {},
    fleetViews: {},

    setFleetView: (id, patch) => set((s) => ({ fleetViews: { ...s.fleetViews, [id]: { ...(s.fleetViews[id] ?? FLEET_VIEW), ...patch } } })),

    hydrate: async (id) => {
      const life = lives.get(id) ?? 0;
      const seen = events.get(id) ?? 0;
      const wantConfig = !(id in get().configs) && !configInFlight.has(id);
      if (wantConfig) configInFlight.add(id);
      const [fleet, config] = await Promise.all([
        api.fleet({ orchestratorId: id }).catch(() => null),
        wantConfig ? api.config({ orchestratorId: id }).catch(() => null) : Promise.resolve(null),
      ]);
      if (wantConfig) configInFlight.delete(id);
      if ((lives.get(id) ?? 0) !== life) return;
      if (fleet?.ok && (events.get(id) ?? 0) === seen) set((s) => ({ fleets: { ...s.fleets, [id]: clean(fleet.data) } }));
      if (config?.ok) set((s) => ({ configs: { ...s.configs, [id]: config.data } }));
    },

    applyEvent: (e) => {
      if (e.type !== 'fleet.update') return;
      const id = e.fleet.orchestratorId;
      events.set(id, (events.get(id) ?? 0) + 1);
      set((s) => ({ fleets: { ...s.fleets, [id]: clean(e.fleet) } }));
    },

    markDecided: (id, requestId) => {
      const list = (decided.get(id) ?? []).filter((r) => r !== requestId);
      list.push(requestId);
      decided.set(id, list.slice(-DECIDED_CAP));
      const current = get().fleets[id];
      if (current?.pending?.requestId === requestId) set((s) => ({ fleets: { ...s.fleets, [id]: clean(current) } }));
    },

    forget: (id) => {
      lives.set(id, (lives.get(id) ?? 0) + 1);
      events.delete(id);
      decided.delete(id);
      const { fleets, configs, fleetViews } = get();
      const nextFleets = without(fleets, id);
      const nextConfigs = without(configs, id);
      const nextViews = without(fleetViews, id);
      if (nextFleets !== fleets || nextConfigs !== configs || nextViews !== fleetViews) set({ fleets: nextFleets, configs: nextConfigs, fleetViews: nextViews });
    },

    runFleetCommand: async (id, call) => {
      const life = lives.get(id) ?? 0;
      const seen = events.get(id) ?? 0;
      const res = await call().catch(
        (e: unknown): Result<FleetState> => ({ ok: false, error: { code: 'INTERNAL', message: e instanceof Error ? e.message : 'Could not reach the core' } }),
      );
      if (res.ok && (lives.get(id) ?? 0) === life && (events.get(id) ?? 0) === seen) {
        set((s) => ({ fleets: { ...s.fleets, [id]: clean(res.data) } }));
      }
      return res;
    },
  }));
}

// The api functions are read at call time, not at module load: app-wide modules (the palette, the
// shortcut handler) import this store, and a test that mocks ./api without these exports must
// still be able to load them.
export const useOrchestratorStore = createOrchestratorStore({
  fleet: (input) => orchestratorFleet(input),
  config: (input) => orchestratorConfig(input),
});

/**
 * Which ids to hydrate and which to forget when the session list changes: every orchestrator
 * not yet `known` is hydrated, every `known` id no longer in the list is forgotten.
 */
export function orchestratorSyncPlan(
  sessions: readonly SessionMeta[],
  known: ReadonlySet<SessionId>,
): { hydrate: SessionId[]; forget: SessionId[] } {
  const present = new Set<SessionId>();
  const hydrate: SessionId[] = [];
  for (const s of sessions) {
    if (!s.orchestrator) continue;
    present.add(s.id);
    if (!known.has(s.id)) hydrate.push(s.id);
  }
  return { hydrate, forget: [...known].filter((id) => !present.has(id)) };
}
