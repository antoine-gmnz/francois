// orchestrator-session §6 — one orchestrator's state for a view: hydrated by
// `orchestrator_get` the first time it is looked at, then kept live by
// `orchestrator.update` (orchestratorStore, fed by the single event router).
// Plus the children the Fleet needs — selected shallowly, so an unrelated
// session's churn does not re-render the pane.

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { OrchestratorState } from '../../../contract/orchestrator-session';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';

export function useOrchestrator(sessionId: SessionId): { state: OrchestratorState | undefined; error: string | undefined } {
  const state = useOrchestratorStore((s) => s.byId[sessionId]);
  const error = useOrchestratorStore((s) => s.errors[sessionId]);
  const ensure = useOrchestratorStore((s) => s.ensure);
  useEffect(() => {
    void ensure(sessionId);
  }, [sessionId, ensure]);
  return { state, error };
}

/** The orchestrator's children (`parentSessionId === sessionId`), live. */
export function useChildren(sessionId: SessionId): SessionMeta[] {
  return useStore(useShallow((s) => s.sessions.filter((session) => session.parentSessionId === sessionId)));
}

/** Open a session in the focused pane — the roster's own routing (split-by-4 FR-19). */
export function openSession(id: SessionId, tab: 'session' | 'diff' = 'session'): void {
  const st = useStore.getState();
  if (st.focusedPaneIndex > 0) {
    st.assignToFocusedPane(id);
    return;
  }
  st.setActiveSessionId(id);
  useStore.getState().setMainTab(tab);
}
