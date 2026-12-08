// orchestrator-session §6 — the frontend mirror of each orchestrator's
// OrchestratorState, keyed by session id. A STANDALONE store (like
// cohorteStore): nothing here belongs on the app store.
//
// Two feeds, nothing else: `ensure` runs `orchestrator_get` the first time an
// orchestrator is looked at (its pane or its roster row), and `apply` takes
// every `orchestrator.update` from the single event router
// (useSessionFleetSync → sessionEventHandler). The core owns the plan — draft
// edits are component state until Approve, never stored here.

import { create } from 'zustand';
import type { SessionId } from '../../contract/common';
import type { OrchestratorState } from '../../contract/orchestrator-session';
import { orchestratorGet } from './api';

export interface OrchestratorStoreState {
  byId: Record<SessionId, OrchestratorState>;
  /** The last `orchestrator_get` failure per session; cleared by a later success. */
  errors: Record<SessionId, string>;
  /** Live update (or a command's returned state). Always wins. */
  apply: (state: OrchestratorState) => void;
  /** First-view hydration — at most one fetch per session while it succeeds. */
  ensure: (sessionId: SessionId) => Promise<void>;
  drop: (sessionId: SessionId) => void;
  /** Tests only. */
  reset: () => void;
}

// Module-level bookkeeping — nothing renders from it.
const inFlight = new Map<SessionId, Promise<void>>();
const fetched = new Set<SessionId>();
/** Bumped on every apply, so a fetch that resolves after a live update is discarded. */
const generation = new Map<SessionId, number>();

export const useOrchestratorStore = create<OrchestratorStoreState>()((set, get) => ({
  byId: {},
  errors: {},
  apply: (state) => {
    generation.set(state.sessionId, (generation.get(state.sessionId) ?? 0) + 1);
    fetched.add(state.sessionId);
    set((s) => {
      const { [state.sessionId]: _dropped, ...errors } = s.errors;
      return { byId: { ...s.byId, [state.sessionId]: state }, errors };
    });
  },
  ensure: (sessionId) => {
    if (fetched.has(sessionId)) return Promise.resolve();
    const running = inFlight.get(sessionId);
    if (running) return running;
    const before = generation.get(sessionId) ?? 0;
    const run = orchestratorGet(sessionId)
      .then((res) => {
        if (res.ok) {
          if ((generation.get(sessionId) ?? 0) !== before) return; // a live update already landed
          get().apply(res.data);
        } else {
          set((s) => ({ errors: { ...s.errors, [sessionId]: res.error.message } }));
        }
      })
      .catch(() => {
        set((s) => ({ errors: { ...s.errors, [sessionId]: 'Could not read the orchestrator.' } }));
      })
      .finally(() => inFlight.delete(sessionId));
    inFlight.set(sessionId, run);
    return run;
  },
  drop: (sessionId) => {
    fetched.delete(sessionId);
    generation.delete(sessionId);
    set((s) => {
      const { [sessionId]: _state, ...byId } = s.byId;
      const { [sessionId]: _error, ...errors } = s.errors;
      return { byId, errors };
    });
  },
  reset: () => {
    inFlight.clear();
    fetched.clear();
    generation.clear();
    set({ byId: {}, errors: {} });
  },
}));
