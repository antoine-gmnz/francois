// orchestrator FR-21 — what an orchestrator asks of you. Pure selectors over its FleetState (the
// orchestratorStore) and the sessions store; the roster row, the session header's pill and the
// plan notification all read them, so they live in src/lib rather than in any one feature.
//
// - pending: a plan waits on your approval → NEEDS YOU, *Wants to spawn N sessions*, pill
//   *Waiting on you · plan of N*. Wins over conducting: the plan is the thing that asks.
// - conducting: some step is active → *Conducting N sessions · k needs you*, pill *Conducting ·
//   N sessions* (the caller appends elapsed). N is the core's live-step meter
//   (`meters.sessions` = queued + active + done), which is what Figma 60 reads ("5 sessions"
//   beside Parallel 3 / 4); k is the orchestrator's children parked on an approval or a question.
// - quiet: neither.
//
// A child's own approval never moves the orchestrator: k is a suffix on its line, not a band.

import type { SessionId, SessionMeta } from '../../contract/common';
import { statusNeedsAttention } from '../../contract/fleet-board';
import type { FleetState } from '../../contract/orchestrator';
import { tokenMeter } from './fleet-cards';
import { cp0ReadyCount } from './fleet-ticket';

export type OrchestratorPhase =
  | { kind: 'pending'; planSize: number }
  /** jira-epic-cohorte FR-45: tickets that would start but for their CP0 — the orchestrator needs you. */
  | { kind: 'yes'; tickets: number }
  /** `tickets`: an epic's fleet, whose steps are tickets (jira-epic-cohorte, brief 74). */
  | { kind: 'conducting'; sessions: number; needsYou: number; tickets?: true }
  | { kind: 'quiet' };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Children of `orchestratorId` currently blocked on the user (an approval or a question). */
export function needsYouCount(orchestratorId: SessionId, sessions: readonly SessionMeta[]): number {
  let n = 0;
  for (const s of sessions) {
    if (s.parentId === orchestratorId && (s.status === 'awaiting_approval' || s.status === 'awaiting_input')) n += 1;
  }
  return n;
}

export function orchestratorPhase(fleet: FleetState | undefined, sessions: readonly SessionMeta[]): OrchestratorPhase {
  if (!fleet) return { kind: 'quiet' };
  if (fleet.pending) return { kind: 'pending', planSize: fleet.pending.steps.length };
  const yes = cp0ReadyCount(fleet);
  if (yes > 0) return { kind: 'yes', tickets: yes };
  if (fleet.steps.some((s) => s.state === 'active')) {
    const phase: OrchestratorPhase = { kind: 'conducting', sessions: fleet.meters.sessions, needsYou: needsYouCount(fleet.orchestratorId, sessions) };
    return fleet.meters.costUsd !== undefined ? { ...phase, tickets: true } : phase;
  }
  return { kind: 'quiet' };
}

/** The orchestrator roster row's second line; `needsYou` is painted in the attention text colour. */
export function orchestratorRosterLine(phase: OrchestratorPhase): { text: string; needsYou: string | null } | null {
  switch (phase.kind) {
    case 'pending':
      return { text: `Wants to spawn ${plural(phase.planSize, 'session')}`, needsYou: null };
    case 'yes':
      return { text: yesLine(phase.tickets), needsYou: null };
    case 'conducting':
      return {
        text: `Conducting ${plural(phase.sessions, phase.tickets ? 'ticket' : 'session')}`,
        needsYou: phase.needsYou > 0 ? `· ${phase.needsYou} needs you` : null,
      };
    default:
      return null;
  }
}

/** The session header's status pill text (FR-21/FR-26); the caller appends ` · <elapsed>`. */
export function orchestratorPillText(phase: OrchestratorPhase): string | null {
  switch (phase.kind) {
    case 'pending':
      return `Waiting on you · plan of ${phase.planSize}`;
    case 'yes':
      return `Waiting on you · ${yesLine(phase.tickets)}`;
    case 'conducting':
      return `Conducting · ${plural(phase.sessions, phase.tickets ? 'ticket' : 'session')}`;
    default:
      return null;
  }
}

/** *2 tickets wait for your yes* (jira-epic-cohorte FR-45). */
export function yesLine(tickets: number): string {
  return `${plural(tickets, 'ticket')} ${tickets === 1 ? 'waits' : 'wait'} for your yes`;
}

/**
 * Orchestrator sessions whose fleet holds a pending plan — they join NEEDS YOU (FR-21) — and, for an
 * epic, those with a ticket that would start but for its CP0 (jira-epic-cohorte FR-45). This is the
 * one trigger source: the roster, the badge, the rail and the focus walk all read it.
 */
export function pendingOrchestratorIds(
  sessions: readonly SessionMeta[],
  fleets: Readonly<Record<SessionId, FleetState | undefined>>,
): Set<SessionId> {
  const out = new Set<SessionId>();
  for (const s of sessions) {
    if (s.orchestrator && (fleets[s.id]?.pending || cp0ReadyCount(fleets[s.id]) > 0)) out.add(s.id);
  }
  return out;
}

/**
 * FRAN-71 — the token budget is spent while the fleet still has work to do, so new spawns are held
 * until you raise it. A fleet whose steps are all settled holds nothing: it has no more to ask.
 */
export function budgetHolds(fleet: FleetState | undefined): boolean {
  // jira-epic-cohorte FR-13: the token budget does not hold an epic's queue; its cost limit does.
  if (fleet?.meters.costUsd !== undefined) return false;
  return fleet !== undefined && tokenMeter(fleet.meters).reached && fleet.steps.some((s) => s.state === 'active' || s.state === 'queued');
}

/**
 * The orchestrators the ROSTER lists under NEEDS YOU: a pending plan, or a spent budget. Wider than
 * `pendingOrchestratorIds` on purpose — the badge, the rail, the focus walk and the notification
 * still follow the plan alone.
 */
export function rosterAttentionIds(
  sessions: readonly SessionMeta[],
  fleets: Readonly<Record<SessionId, FleetState | undefined>>,
): Set<SessionId> {
  const out = pendingOrchestratorIds(sessions, fleets);
  for (const s of sessions) if (s.orchestrator && budgetHolds(fleets[s.id])) out.add(s.id);
  return out;
}

/**
 * FRAN-70 — the orchestrators that are conducting: a step is active, or a child's turn is live. They
 * read RUNNING between their own turns too, since what they run is still running.
 */
export function conductingOrchestratorIds(
  sessions: readonly SessionMeta[],
  fleets: Readonly<Record<SessionId, FleetState | undefined>>,
): Set<SessionId> {
  const live = new Set<SessionId>();
  for (const s of sessions) if (s.parentId && (s.status === 'running' || s.status === 'starting')) live.add(s.parentId);
  const out = new Set<SessionId>();
  for (const s of sessions) {
    if (s.orchestrator && (live.has(s.id) || fleets[s.id]?.steps.some((st) => st.state === 'active'))) out.add(s.id);
  }
  return out;
}

/**
 * FR-21 — the ONE "needs you" rule for every app-wide surface (the app bar's waiting badge and
 * its jump, the rail, the palette's Overview hint, the pane focus walk, the Overview): parked on
 * an approval or a question, or an orchestrator whose plan waits on you (`pendingOrchestratorIds`).
 */
export function sessionNeedsYou(
  session: Pick<SessionMeta, 'id' | 'status'>,
  pendingIds: ReadonlySet<SessionId> = new Set(),
): boolean {
  return statusNeedsAttention(session.status) || pendingIds.has(session.id);
}

/** What a plan notification names as the ask ("<name> · needs approval: spawn 3 sessions"). */
export function spawnPlanLabel(steps: number): string {
  return `spawn ${plural(steps, 'session')}`;
}
