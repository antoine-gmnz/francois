// jira-epic-cohorte FR-41 – FR-44, brief §74 (Figma 74 449:47612, 74a 457:51824, 74b 457:52179,
// 74d 458:52420) — the pure half of an epic's fleet cards: every word a ticket card says, from its
// step and the feature cohorte drives. The spec decides what the app does, the brief the words.
// The FleetCardTicket*.tsx files draw them; session steps never come here.

import type { CohorteFeatureState, CohorteRun } from '../../../contract/cohorte-native-v4';
import type { AppError } from '../../../contract/common';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { FleetMeters, FleetState, FleetStep, FleetStepCohorte, TicketHold } from '../../../contract/orchestrator';
import { isConfirmBusy } from '../../lib/confirm-lock';
import { stepDeadDeps } from '../../lib/fleet-cards';
import { actErrorLine } from '../cohorte/waiting-card';

// ---------- names and money ----------

/** `ORB-405 · backoff-cap`: the Jira key names the ticket, cohorte's id never shows (brief). */
export function ticketTitle(step: FleetStep): string {
  const key = step.step.ticket?.ref.key;
  return key ? `${key} · ${step.step.name}` : step.step.name;
}

/** The ticket's key, else the step's name: what a line about another step calls it. */
export function ticketName(step: FleetStep | undefined): string {
  return step?.step.ticket?.ref.key ?? step?.step.name ?? 'an unknown step';
}

export function usd(n: number): string {
  return `$${(Math.round(n * 100) / 100).toFixed(2)}`;
}

/** `$40` for a round limit, `$40.50` otherwise. */
function usdLimit(n: number): string {
  return Number.isInteger(n) ? `$${n}` : usd(n);
}

export function joinKeys(keys: readonly string[]): string {
  if (keys.length <= 1) return keys[0] ?? '';
  return `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
}

// ---------- the line `cohorte · <stage>` ----------

type KnownPhase = 'provisioning' | 'framing' | 'freezing' | 'autopilot' | 'building' | 'checkpoint' | 'pr' | 'merging' | 'closing' | 'done' | 'failed' | 'abandoned';

const PHASE_WORDS: Record<KnownPhase, string> = {
  provisioning: 'provisioning',
  framing: 'the lead is framing',
  freezing: 'freezing the spec',
  autopilot: 'autopilot',
  building: 'building',
  checkpoint: 'at a checkpoint',
  pr: 'pull request open',
  merging: 'merging',
  closing: 'closing',
  done: 'done',
  failed: 'failed',
  abandoned: 'abandoned',
};

const isKnown = (p: string): p is KnownPhase => p in PHASE_WORDS;

/** What cohorte is at: the open checkpoint first, then the phase in words, then the ticket's status. */
export function stageWords(c: FleetStepCohorte | undefined, feature: CohorteFeatureState | undefined): string | null {
  const f = feature?.feature;
  // FR-48: a PR closed without a merge is said first, whatever the feature still shows.
  if (c?.pr?.state === 'CLOSED') return `PR #${c.pr.number} closed without a merge`;
  if (f?.checkpoint) return f.checkpoint.kind.toUpperCase();
  const phase = f?.phase ?? c?.phase ?? null;
  if (phase) {
    if (phase === 'autopilot' && f && f.rounds > 0) return `autopilot · review round ${f.rounds}`;
    if (phase === 'pr' && c?.pr) return `PR #${c.pr.number} open`;
    return isKnown(phase) ? PHASE_WORDS[phase] : phase;
  }
  return c?.status ?? null;
}

/** `cohorte · <stage>`, and the muted `· N behind main` when main moved on (FR-23, FR-41). */
export function cohorteLine(step: FleetStep, feature: CohorteFeatureState | undefined): { text: string; behind: string | null } {
  const stage = stageWords(step.cohorte, feature);
  const behind = step.cohorte?.behind;
  return { text: stage ? `cohorte · ${stage}` : 'cohorte', behind: behind && behind > 0 ? `· ${behind} behind main` : null };
}

/** The ticket's cost, cohorte's figure (FR-12). */
export function ticketCost(step: FleetStep, feature: CohorteFeatureState | undefined): string {
  return usd(feature?.feature.costUsd ?? step.cohorte?.costUsd ?? 0);
}

// ---------- the steps of a running card ----------

export interface TicketStepRow {
  key: string;
  verb: string;
  target: string;
  figure: string;
}

export interface TicketSteps {
  settled: TicketStepRow[];
  live: { verb: string; target: string } | null;
}

const minutes = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};

/**
 * FR-41: the last two finished stages and the one in progress, from `feature.stages`. While the lead
 * frames there are no stages yet: its run's tool calls stand in (`cohorte_run` on `leadRunId`).
 */
export function ticketSteps(feature: CohorteFeatureState | undefined, leadRun: CohorteRun | null): TicketSteps {
  const f = feature?.feature;
  if (f?.phase === 'framing' && leadRun) {
    const calls = leadRun.entries.flatMap((e, i) => (e.kind === 'tool' ? [{ key: `${i}`, verb: e.name, target: e.summary ?? '', figure: '' }] : []));
    const live = calls[calls.length - 1];
    return { settled: calls.slice(-3, -1), live: live ? { verb: live.verb, target: live.target } : null };
  }
  const stages = f?.stages ?? [];
  const rows = stages.map((s, i) => {
    const start = s.startedAt ? Date.parse(s.startedAt) : NaN;
    const end = s.endedAt ? Date.parse(s.endedAt) : NaN;
    const running = s.status.toLowerCase() === 'running' && !s.endedAt;
    const took = Number.isNaN(start) || Number.isNaN(end) ? '' : minutes(end - start);
    const failed = /fail|error/i.test(s.status);
    return { running, row: { key: `${i}:${s.stage}`, verb: cap(s.stage), target: s.note ?? '', figure: failed ? (took ? `failed · ${took}` : 'failed') : took } };
  });
  const liveRow = [...rows].reverse().find((r) => r.running);
  const settled = rows.filter((r) => !r.running).slice(-2).map((r) => r.row);
  return { settled, live: liveRow ? { verb: liveRow.row.verb, target: liveRow.row.target } : null };
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// ---------- needs you (74a) ----------

/** What it wants, beside the name. Keyed by the waiting card's kind, so it matches its body. */
export const TICKET_WANTS: Record<string, string> = {
  cp0: 'waits for your yes',
  lead: 'asks you a question',
  cp1: 'wants its plan approved',
  cp2: 'asks you a question',
  cp3: 'is ready to ship',
  cp4: 'waits for its acceptance',
  merge: 'is ready to merge',
  elsewhere: 'is driven elsewhere',
  failed: 'failed in cohorte',
  other: 'waits on you',
  none: 'waits on you',
};

export function ticketWants(kind: string, atTerminal: boolean): string {
  if (kind === 'cp2' && atTerminal) return 'needs an answer at a terminal';
  return TICKET_WANTS[kind] ?? 'waits on you';
}

/** The fleet keeps only the answers that move the ticket on; these stay behind **Open** (brief 74a). */
export const FLEET_OMITTED_ACTIONS: readonly string[] = ['reject', 'reframe', 'abandon'];

/** The CP0 card's body: what a yes does now. */
export function cp0Body(step: FleetStep, fleet: Pick<FleetState, 'steps' | 'meters'>): string {
  const merged = step.afterKeys.map((k) => ticketName(fleet.steps.find((s) => s.key === k)));
  const what = merged.length > 0 ? `${joinKeys(merged)} ${merged.length === 1 ? 'is' : 'are'} merged` : 'Nothing holds it back';
  const slot = fleet.meters.active < fleet.meters.maxParallel ? ' and a slot is free' : '';
  return `${what}${slot}. cohorte takes this ticket once you confirm it.`;
}

// ---------- queued (74b) ----------

export type HoldTone = 'attention' | 'danger' | 'muted';
export type HoldAction = 'backlog' | 'tryAgain' | 'startNow';

export interface TicketHoldLine {
  text: string | null;
  tone: HoldTone;
  action: HoldAction;
  /** cohorte is missing or too old: **Open Settings** beside the action. */
  settings: boolean;
}

const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? s.trim();
const noStop = (s: string) => s.trim().replace(/[.\s]+$/, '');

/** Each hold of §7 in the brief's words. Exhaustive: a new hold does not compile. */
const HOLD_LINE: Record<TicketHold, (e: AppError | undefined, account: string | null) => Omit<TicketHoldLine, 'action'> & { action: HoldAction }> = {
  cp0: () => ({ text: 'Waits for your yes (CP0).', tone: 'attention', action: 'backlog', settings: false }),
  notFiled: (e) =>
    e
      ? { text: `Not filed in cohorte: ${noStop(firstLine(e.message))}.`, tone: 'danger', action: 'tryAgain', settings: false }
      : { text: 'Not filed in cohorte yet.', tone: 'muted', action: 'startNow', settings: false },
  fetchFailed: (e) => ({
    text: `Not taken: git fetch origin failed${e ? `, ${noStop(firstLine(e.message))}` : ''}. It would start from an old main.`,
    tone: 'danger',
    action: 'tryAgain',
    settings: false,
  }),
  cohorteUnavailable: (e) => ({ text: unavailableLine(e), tone: 'muted', action: 'tryAgain', settings: true }),
  cohorteMissing: (_e, account) => ({
    text: account ? `Held: not in cohorte's list. It was filed with the Claude account ${account}.` : "Held: not in cohorte's list.",
    tone: 'muted',
    action: 'tryAgain',
    settings: false,
  }),
  takeFailed: (e) => ({ text: `Not taken: cohorte answered "${e ? firstLine(e.message) : 'no'}".`, tone: 'danger', action: 'tryAgain', settings: false }),
};

function unavailableLine(e: AppError | undefined): string {
  if (e?.code === 'COHORTE_CLI_MISSING' || e?.code === 'COHORTE_NOT_DETECTED') return 'Held: cohorte is not on the PATH of this machine.';
  const version = (e?.detail as { version?: unknown } | undefined)?.version;
  if (e?.code === 'COHORTE_CLI_INCOMPATIBLE') return `Held: cohorte${typeof version === 'string' ? ` ${version}` : ''} is installed, it takes 4.2 or later.`;
  return 'Held: cohorte cannot say this ticket can start.';
}

/** The cost line of 74b: `Held: cost limit reached, $40.10 of $40`. */
export function costHeldLine(m: FleetMeters): string | null {
  if (m.costBudgetUsd === undefined || (m.costUsd ?? 0) < m.costBudgetUsd) return null;
  return `Held: cost limit reached, ${usd(m.costUsd ?? 0)} of ${usdLimit(m.costBudgetUsd)}`;
}

/**
 * Why a queued ticket has not started: its own hold first (only it can be cleared from the card),
 * then a dependency that will never be merged, then the fleet's holds — paused, cost, slots. A
 * dependency still under way is told by the list of dependencies, so the line says nothing more.
 */
export function ticketHoldLine(step: FleetStep, fleet: FleetState, account: string | null = null): TicketHoldLine {
  const hold = step.cohorte?.hold;
  if (hold) return HOLD_LINE[hold](step.cohorte?.holdError, account);
  const dead = stepDeadDeps(step, fleet);
  if (dead.length > 0) return { text: `Won't start on its own: ${joinKeys(dead.map(ticketName))} did not finish`, tone: 'danger', action: 'startNow', settings: false };
  const muted = (text: string | null): TicketHoldLine => ({ text, tone: 'muted', action: 'startNow', settings: false });
  if (fleet.paused) return muted('Held: fleet paused');
  const cost = costHeldLine(fleet.meters);
  if (cost) return muted(cost);
  if (step.afterKeys.some((k) => fleet.steps.find((s) => s.key === k)?.state !== 'done')) return muted(null);
  return muted(fleet.meters.active >= fleet.meters.maxParallel ? 'Waits for a free slot' : 'Starting…');
}

/** The dependencies not merged yet, by their keys (FR-43). */
export function unmergedDeps(step: FleetStep, fleet: Pick<FleetState, 'steps'>): string[] {
  return step.afterKeys.filter((k) => fleet.steps.find((s) => s.key === k)?.state !== 'done').map((k) => ticketName(fleet.steps.find((s) => s.key === k)));
}

/** The first click of *Start now* on an unmerged dependency (brief 74b). */
export function unmergedAsk(keys: readonly string[]): string {
  return `${joinKeys(keys)} ${keys.length === 1 ? 'is' : 'are'} not merged. Started now, this ticket is built without its changes.`;
}

/** What stays on the card once it started without them (FR-43). */
export function startedWithoutLine(step: FleetStep, fleet: Pick<FleetState, 'steps'>): string | null {
  const keys = step.step.ticket?.startedWithout ?? [];
  if (keys.length === 0) return null;
  return `Started without ${joinKeys(keys.map((k) => ticketName(fleet.steps.find((s) => s.key === k))))}: its changes are not in this branch.`;
}

/** A refusal of *Start now* or *Retry*: the card keeps the line of the hold it hit (74b). */
export type TicketRefusal = { kind: 'unmerged' } | { kind: 'line'; text: string };

export function ticketRefusal(error: AppError, meters: FleetMeters): TicketRefusal {
  const d = (error.detail ?? {}) as { limit?: unknown; hold?: unknown };
  if (error.code === 'ORCH_STEP_HELD' && d.hold === 'unmergedDependency') return { kind: 'unmerged' };
  if (error.code === 'ORCH_LIMIT_REACHED' && d.limit === 'parallel') return { kind: 'line', text: 'Waits for a free slot' };
  if (error.code === 'ORCH_LIMIT_REACHED' && d.limit === 'cost') return { kind: 'line', text: costHeldLine(meters) ?? 'Held: cost limit reached' };
  if (error.code === 'ORCH_STEP_NOT_QUEUED') return { kind: 'line', text: 'Already starting.' };
  if (error.code === 'ORCH_STEP_NOT_FAILED') return { kind: 'line', text: 'Nothing to retry now: a Retry was just sent, or cohorte no longer says it failed.' };
  return { kind: 'line', text: error.message };
}

/** The line under **Move to backlog…** when its click failed; a busy confirmation is no failure (FR-40). */
export function cp0ClickError(error: AppError | null): string | null {
  return error && !isConfirmBusy(error) ? actErrorLine(error) : null;
}

// ---------- failed (74b) ----------

/** The reason in place of the summary, and whether **Retry** is offered (FR-43a). */
export function ticketFailure(step: FleetStep, feature: CohorteFeatureState | undefined): { line: string; retry: boolean } {
  const phase = feature?.feature.phase ?? step.cohorte?.phase ?? null;
  if (phase === 'abandoned') return { line: 'Abandoned in cohorte, its branch is kept', retry: false };
  if (!phase && step.cohorte?.status === 'rejected') return { line: 'Rejected in cohorte', retry: false };
  const line = feature?.feature.error ?? step.error?.message ?? 'Failed in cohorte';
  return { line, retry: phase === 'failed' };
}

// ---------- merged ----------

/** `merged 1d`: when Francois first saw the merge (FR-8). */
export function mergedWords(step: FleetStep, now: number): string {
  return step.endedAt === undefined ? 'merged' : `merged ${formatRelativeTime(step.endedAt, now)}`;
}

/**
 * The merged card's line. A merge is final, so what cohorte does next is a note: CP4 holds nothing,
 * and a drive cut while closing — back at CP2 — is said in the brief's words (FR-41).
 */
export function mergedLine(step: FleetStep, feature: CohorteFeatureState | undefined): { text: string; problem: boolean } {
  const f = feature?.feature;
  const atCp2 = f?.checkpoint?.kind === 'cp2' || (f !== undefined && feature?.waiting.code === 'question');
  if (atCp2) return { text: 'Merged. cohorte was interrupted while closing it', problem: true };
  if (f?.checkpoint?.kind === 'cp4') return { text: 'cohorte · CP4 · waiting on its acceptance', problem: false };
  const stage = stageWords(step.cohorte, feature);
  return { text: stage ? `cohorte · ${stage}` : 'cohorte', problem: false };
}

// ---------- FR-47: a close cohorte refused ----------

/**
 * The PR watch saw the merge and cohorte refused the close: the core keeps cohorte's message on the
 * step with no hold, and sends the close again after its backoff. A queued step's hold keeps its own
 * line (HOLD_LINE).
 */
export function closeRefusedLine(c: FleetStepCohorte | undefined): string | null {
  if (!c?.holdError || c.hold) return null;
  return `Merged on GitHub, but cohorte refused to close it: ${noStop(firstLine(c.holdError.message))}. Francois sends it again.`;
}

// ---------- 74d: a drive that cannot be paused ----------

export function pauseLine(c: FleetStepCohorte | undefined): string | null {
  switch (c?.pause) {
    case 'requested':
      return 'Pause requested — the autopilot stops at CP2 when this stage ends';
    case 'unsupported':
      return "Can't be paused: cohorte 4.2 has no pause. It goes on until it needs you.";
    case 'notPausable':
      return c.phase === 'framing' ? "Can't be paused: the lead is framing. It stops at its plan, for your approval." : `Can't be paused: it is ${c.phase ?? 'busy'}. It goes on until it needs you.`;
    case 'elsewhere':
      return "Can't be paused from here: another driver runs it.";
    case 'failed':
      return 'The pause was not sent: cohorte refused it.';
    default:
      return null;
  }
}

// ---------- the strip (FR-44) ----------

/** **Cost** `$14.20`, with the limit and a bar only when there is one. */
export function costMeter(m: FleetMeters): { text: string; fraction: number | null; reached: boolean } | null {
  if (m.costUsd === undefined) return null;
  const limit = m.costBudgetUsd;
  if (limit === undefined) return { text: usd(m.costUsd), fraction: null, reached: false };
  return { text: `${usd(m.costUsd)} / ${usdLimit(limit)}`, fraction: limit > 0 ? Math.min(1, m.costUsd / limit) : 1, reached: m.costUsd >= limit };
}

/** An epic's fleet: the meters say so (`costUsd` present ⇔ an epic). */
export function isEpicFleet(fleet: Pick<FleetState, 'meters'> | undefined): boolean {
  return fleet?.meters.costUsd !== undefined;
}

// ---------- Limits: the cost limit (brief "Not drawn": the stepper of 60, with dollars) ----------

/** The rungs the cost stepper walks, in dollars; below the first is *off* (FR-13, D6). */
export const COST_LADDER: readonly number[] = [5, 10, 20, 40, 60, 100, 200, 500, 1000, 2000, 5000, 10_000];

/** One click of the cost stepper: `undefined` is off. A value between two rungs goes to the next one. */
export function stepCostLimit(current: number | undefined, dir: 1 | -1): number | undefined {
  if (current === undefined) return dir > 0 ? COST_LADDER[0] : undefined;
  if (dir > 0) return COST_LADDER.find((r) => r > current) ?? current;
  const below = [...COST_LADDER].reverse().find((r) => r < current);
  return below;
}

export function costLimitWords(limit: number | undefined): string {
  return limit === undefined ? 'off' : usdLimit(limit);
}
