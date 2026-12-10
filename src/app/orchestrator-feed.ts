// orchestrator FR-21 / §6 — the app's ONE subscriber to francois://orchestrator/event, installed
// from App's mount effect beside initNotifications / initCohorteFeed. Every `fleet.update` goes
// to the orchestratorStore first, then to the notification/audio trigger source (which derives
// "a plan became pending" itself). No component opens a listener of its own.
//
// It also keeps the store hydrated: at install and on every session-list change, each
// orchestrator not yet known is fetched (so the roster shows pending plans and queued steps
// without the session being opened) and each one that left the list is forgotten; a switch onto
// an orchestrator re-fetches its fleet (§6 "hydrates on session switch").
//
// Lives in src/app because it joins a src/lib store with a feature (notifications) — a lib module
// importing a feature is a pinned boundary violation (src/lib/frontend-boundaries.test.ts).

import type { SessionId } from '../../contract/common';
import { consumeOrchestratorEvent, forgetPlanTriggers } from '../features/notifications/trigger';
import { onOrchestratorEvent } from '../lib/api';
import { orchestratorSyncPlan, useOrchestratorStore } from '../lib/orchestratorStore';
import { useStore } from '../lib/store';

let installed = false;
const known = new Set<SessionId>();

/** Returns the ids it started hydrating. */
function syncWithSessions(): SessionId[] {
  const plan = orchestratorSyncPlan(useStore.getState().sessions, known);
  const store = useOrchestratorStore.getState();
  for (const id of plan.forget) {
    known.delete(id);
    store.forget(id);
    forgetPlanTriggers(id);
  }
  for (const id of plan.hydrate) {
    known.add(id);
    void store.hydrate(id);
  }
  return plan.hydrate;
}

/** Idempotent — a second mount effect never double-subscribes. */
export function initOrchestratorFeed(): void {
  if (installed) return;
  installed = true;

  void onOrchestratorEvent((e) => {
    useOrchestratorStore.getState().applyEvent(e);
    consumeOrchestratorEvent(e);
  }).catch(() => {
    /* no runtime behind the stream — the store simply stays at its hydrated state */
  });

  syncWithSessions();
  useStore.subscribe((state, previous) => {
    const started = state.sessions !== previous.sessions ? syncWithSessions() : [];
    const id = state.activeSessionId;
    if (id === null || id === previous.activeSessionId) return;
    // A switch onto a known orchestrator re-fetches; one hydrated by this very change needs no second fetch.
    if (known.has(id) && !started.includes(id)) void useOrchestratorStore.getState().hydrate(id);
  });
}
