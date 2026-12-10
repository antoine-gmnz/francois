// audio-cues FR-1/FR-2/FR-3 — the single trigger source shared by every sink
// (banners in notifications.ts, tones in sound.ts). `DeriveState`,
// `deriveTrigger`, `settleTrigger` and the one module-level `deriveState`
// moved verbatim from notifications.ts; behaviour is unchanged, including the
// two shipped divergences from notifications.md §5: `isBusyStatus(previous)`
// (not `previous === 'running'`) and the settle-out-of-park/starting cases.

import type { BlockId, SessionEvent, SessionId, SessionStatus } from '../../../contract/common';
import { isBusyStatus } from '../../../contract/fleet-board';
import type { NotifyTrigger } from '../../../contract/notifications';
import { isSettleStatus } from '../../../contract/notifications';
import type { OrchestratorEvent } from '../../../contract/orchestrator';
import { spawnPlanLabel } from '../../lib/orchestrator-attention';
import { subscribeSessionEvents } from '../../lib/session-events';

export interface DeriveState {
  lastStatus: Map<SessionId, SessionStatus>;
  seenAsks: Set<BlockId>;
}

/** Shared by the three settle sources (§5): one map, so an ask-then-error pair fires at most once. */
function settleTrigger(sessionId: SessionId, nextStatus: SessionStatus, state: DeriveState): NotifyTrigger | null {
  const previous = state.lastStatus.get(sessionId);
  state.lastStatus.set(sessionId, nextStatus);
  // isBusyStatus, not `=== 'running'`: a turn can settle out of any in-flight
  // status. Interrupting an approval card goes awaiting_approval → idle, and a
  // spawn failure goes starting → error — both are turns the user was waiting
  // on, and both fired no notification while this only recognised `running`.
  if (previous !== undefined && isBusyStatus(previous) && isSettleStatus(nextStatus)) {
    return { class: 'turnDone', kind: 'settle', sessionId, status: nextStatus };
  }
  return null;
}

/**
 * FR-6/FR-14 (notifications) — maps an event to a trigger, mutating `state`.
 * Pure otherwise: gating (whether a sink actually fires) is each sink's own
 * job, not this one's — a muted class must still update
 * `lastStatus`/`seenAsks` so re-enabling it later sees the correct baseline.
 */
export function deriveTrigger(e: SessionEvent, state: DeriveState): NotifyTrigger | null {
  switch (e.type) {
    case 'permission.asked': {
      if (state.seenAsks.has(e.blockId)) return null; // never re-fire a resolved/replayed ask
      state.seenAsks.add(e.blockId);
      return { class: 'attention', kind: 'approval', sessionId: e.sessionId, toolName: e.ask.toolName };
    }
    case 'question.asked': {
      if (state.seenAsks.has(e.blockId)) return null;
      state.seenAsks.add(e.blockId);
      return { class: 'attention', kind: 'question', sessionId: e.sessionId };
    }
    case 'session.status':
      return settleTrigger(e.sessionId, e.status, state);
    case 'session.meta':
      return settleTrigger(e.meta.id, e.meta.status, state);
    case 'session.error':
      return settleTrigger(e.sessionId, 'error', state);
    default:
      return null;
  }
}

/** orchestrator FR-21: the last pending requestId seen per orchestrator (absent = none). */
export interface PlanDeriveState {
  lastRequest: Map<SessionId, string | undefined>;
  /** Requests already notified, newest PLAN_NOTIFIED_CAP per orchestrator — never twice. */
  notified: Map<SessionId, string[]>;
}

export const PLAN_NOTIFIED_CAP = 16;

/**
 * orchestrator FR-21 — "a plan became pending": the fleet's `pending` went from absent to
 * present, or its requestId changed. Fires once per request, never on the many `fleet.update`s
 * (meters, step states) that carry the same pending plan. It rides the approval kind, so it is
 * the same class — banner and cue — as a session blocked on an approval; the contract's
 * NotifyTrigger union has no plan kind, and the body reads "<name> · needs approval: spawn N
 * sessions". Derived from events only, never from a hydrate, so a fetch racing the event cannot
 * swallow the notification. A request fires at most once even if its `pending` goes away and comes
 * back (a stale `fleet.update` the core emitted outside its gate lock).
 */
export function derivePlanTrigger(e: OrchestratorEvent, state: PlanDeriveState): NotifyTrigger | null {
  if (e.type !== 'fleet.update') return null;
  const { orchestratorId, pending } = e.fleet;
  const previous = state.lastRequest.get(orchestratorId);
  state.lastRequest.set(orchestratorId, pending?.requestId);
  if (!pending || pending.requestId === previous) return null;
  const seen = state.notified.get(orchestratorId) ?? [];
  if (seen.includes(pending.requestId)) return null;
  state.notified.set(orchestratorId, [...seen, pending.requestId].slice(-PLAN_NOTIFIED_CAP));
  return { class: 'attention', kind: 'approval', sessionId: orchestratorId, toolName: spawnPlanLabel(pending.steps.length) };
}

// ---------- runtime wiring (FR-2/FR-3): one subscription, many sinks ----------

const deriveState: DeriveState = { lastStatus: new Map(), seenAsks: new Set() };
const planState: PlanDeriveState = { lastRequest: new Map(), notified: new Map() };
const sinks: Array<(t: NotifyTrigger) => void> = [];
let subscribed = false;

function dispatch(trigger: NotifyTrigger | null): void {
  if (!trigger) return;
  for (const sink of sinks) {
    try {
      sink(trigger);
    } catch {
      /* FR-2: a sink that throws never blocks the others */
    }
  }
}

function handleSessionEvent(e: SessionEvent): void {
  dispatch(deriveTrigger(e, deriveState));
}

/**
 * orchestrator FR-21: the trigger source's second input. Called by the app's ONE subscriber to
 * francois://orchestrator/event (src/app/orchestrator-feed.ts), which also feeds the
 * orchestratorStore — this module opens no orchestrator listener of its own.
 */
export function consumeOrchestratorEvent(e: OrchestratorEvent): void {
  dispatch(derivePlanTrigger(e, planState));
}

/** The orchestrator left the session list: drop what was remembered for it. */
export function forgetPlanTriggers(orchestratorId: SessionId, state: PlanDeriveState = planState): void {
  state.lastRequest.delete(orchestratorId);
  state.notified.delete(orchestratorId);
}

/**
 * FR-2 — appends a sink, run in registration order on every non-null trigger.
 * FR-22 (transcript-scale): registers as a `'*'` consumer through the one
 * router subscription, exactly once, on the first registration.
 */
export function registerTriggerSink(sink: (t: NotifyTrigger) => void): void {
  sinks.push(sink);
  if (!subscribed) {
    subscribed = true;
    void subscribeSessionEvents('*', handleSessionEvent);
  }
}
