// jira-epic-cohorte FR-38 — the CP0 sitting of each epic orchestrator, by orchestrator id. Memory only:
// a sitting is something the user is doing now, and it never survives a restart (the tickets then
// wait at CP0 on their cards). A standalone store, like cohorteStore. The rules are in cp0-sitting.ts.

import { create } from 'zustand';
import { beginSitting, type SittingState } from './cp0-sitting';

export interface Cp0SittingStoreState {
  sittings: Readonly<Record<string, SittingState>>;
  /** An epic's order was approved here: its sitting starts. */
  begin: (orchestratorId: string, requestId: string) => void;
  update: (orchestratorId: string, fn: (s: SittingState) => SittingState) => void;
  /** The card was closed: the sitting is forgotten. */
  clear: (orchestratorId: string) => void;
}

export const useCp0SittingStore = create<Cp0SittingStoreState>((set) => ({
  sittings: {},
  begin: (id, requestId) => set((st) => ({ sittings: { ...st.sittings, [id]: beginSitting(id, requestId) } })),
  update: (id, fn) =>
    set((st) => {
      const cur = st.sittings[id];
      if (!cur) return {};
      const next = fn(cur);
      return next === cur ? {} : { sittings: { ...st.sittings, [id]: next } };
    }),
  clear: (id) =>
    set((st) => {
      if (!st.sittings[id]) return {};
      const rest = { ...st.sittings };
      delete rest[id];
      return { sittings: rest };
    }),
}));
