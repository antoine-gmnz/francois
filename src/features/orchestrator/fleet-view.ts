// orchestrator §8 "60" (Figma 330:31057 "Fleet", 331:30862 "Spawn group", 331:30923 "Waiting")
// — the pure half of the Fleet pane and the Conductor's conducting block. FleetPane.tsx and
// ConductingBlock.tsx render it.
//
// One card per FleetStep in the store's order (plan order, requests in acceptance order); a
// `dropped` step paints nothing. The card's kind joins the step's state with its child's live
// status: a child parked on an approval or a question is *needs you* whatever the step says —
// a `done` step whose child asks again in a later turn included — so the strip, the cards and
// `needsYouCount` (orchestrator-attention.ts) never disagree. Cards are numbered by the fleet's one
// rule (src/lib/fleet-steps: painted position among non-dropped steps), the same the roster's
// `via … · step n` reads — not `step.index`, which a second accepted plan restarts at 1.

import type { AppError, SessionId, SessionMeta } from '../../../contract/common';
import { formatContextTokens, formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime, type SessionDerived } from '../../../contract/fleet-board';
import type { FleetMeters, FleetState, FleetStep, PlanStep } from '../../../contract/orchestrator';
import type { AskLine } from '../../lib/ask-line';
import { fleetStepNumbers } from '../../lib/fleet-steps';

export type FleetCardKind = 'active' | 'needsYou' | 'done' | 'failed' | 'queued';
export type FleetAsk = 'approval' | 'question';

export interface FleetCard {
  key: string;
  /** 1-based painted position. */
  number: number;
  step: FleetStep;
  kind: FleetCardKind;
  ask: FleetAsk | null;
  /** The child session, or null before it exists / after it was removed. */
  child: SessionMeta | null;
}

export function fleetCardKind(step: FleetStep, child: SessionMeta | undefined): { kind: FleetCardKind; ask: FleetAsk | null } {
  if (step.state === 'queued') return { kind: 'queued', ask: null };
  if (step.state === 'failed' || step.state === 'dropped') return { kind: 'failed', ask: null };
  if (child?.status === 'awaiting_approval') return { kind: 'needsYou', ask: 'approval' };
  if (child?.status === 'awaiting_input') return { kind: 'needsYou', ask: 'question' };
  return { kind: step.state === 'done' ? 'done' : 'active', ask: null };
}

export function fleetCards(fleet: FleetState | undefined, sessions: readonly SessionMeta[]): FleetCard[] {
  if (!fleet) return [];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const numbers = fleetStepNumbers(fleet);
  const out: FleetCard[] = [];
  for (const step of fleet.steps) {
    const number = numbers.get(step.key);
    if (number === undefined) continue; // dropped
    const child = step.sessionId ? byId.get(step.sessionId) : undefined;
    out.push({ key: step.key, number, step, ...fleetCardKind(step, child), child: child ?? null });
  }
  return out;
}

/**
 * FRAN-56 (TC-8): the fleet row's provider mark is alive only while its child is
 * writing — a started child whose session is `running`. A step with no child yet,
 * a child parked on you, idle, done or failed keeps a still mark.
 */
export function fleetMarkLive(card: FleetCard): boolean {
  return card.kind === 'active' && card.child?.status === 'running';
}

// ---------- the meter strip ----------

export interface FleetCounts {
  running: number;
  needsYou: number;
  done: number;
  queued: number;
  failed: number;
}

export function fleetCounts(cards: readonly FleetCard[]): FleetCounts {
  const counts: FleetCounts = { running: 0, needsYou: 0, done: 0, queued: 0, failed: 0 };
  for (const c of cards) {
    if (c.kind === 'active') counts.running += 1;
    else counts[c.kind] += 1;
  }
  return counts;
}

export type FleetCountKey = keyof FleetCounts;

const COUNT_WORD: Record<FleetCountKey, string> = {
  running: 'running',
  needsYou: 'needs you',
  done: 'done',
  queued: 'queued',
  failed: 'failed',
};
const COUNT_ORDER: readonly FleetCountKey[] = ['running', 'needsYou', 'done', 'queued', 'failed'];

/** The strip's counts in Figma order; a zero says nothing and is left out. */
export function fleetCountItems(counts: FleetCounts): { key: FleetCountKey; label: string }[] {
  return COUNT_ORDER.filter((k) => counts[k] > 0).map((key) => ({ key, label: `${counts[key]} ${COUNT_WORD[key]}` }));
}

/** `950`, `12.3K`, `250K`, `1.2M`, `3M`. */
export function formatTokenCount(n: number): string {
  const trim = (v: number) => String(Math.round(v * 10) / 10);
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trim(n / 1_000)}K`;
  return String(Math.max(0, Math.round(n)));
}

const ratio = (a: number, b: number) => (b > 0 ? Math.min(1, Math.max(0, a / b)) : 0);

export const PARTIAL_USAGE_TITLE = "some sessions don't report usage";

/** *Tokens* `used / budget` — `~` and a tooltip when some child reports no usage (FR-17, §7.5). */
export function tokenMeter(m: FleetMeters): { text: string; fraction: number; title: string | null; reached: boolean } {
  const text = `${m.tokensPartial ? '~' : ''}${formatTokenCount(m.tokensUsed)} / ${formatTokenCount(m.tokenBudget)}`;
  return { text, fraction: ratio(m.tokensUsed, m.tokenBudget), title: m.tokensPartial ? PARTIAL_USAGE_TITLE : null, reached: m.tokensUsed >= m.tokenBudget };
}

/** *Parallel* `active / maxParallel`. */
export function parallelMeter(m: FleetMeters): { text: string; fraction: number } {
  return { text: `${m.active} / ${m.maxParallel}`, fraction: ratio(m.active, m.maxParallel) };
}

// ---------- a card's words ----------

/** `orbit · feat/auth-retry`, or the project alone in its checkout. */
export function stepWhere(step: Pick<PlanStep, 'projectName' | 'worktree' | 'branch'>): string {
  return step.worktree && step.branch ? `${step.projectName} · ${step.branch}` : step.projectName;
}

/** `after 1 · 2` — the painted numbers of its dependencies; null when none is painted. */
export function afterLabel(card: FleetCard, cards: readonly FleetCard[]): string | null {
  const numbers = card.step.afterKeys
    .map((k) => cards.find((c) => c.key === k)?.number)
    .filter((n): n is number => n !== undefined);
  return numbers.length > 0 ? `after ${numbers.join(' · ')}` : null;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export type QueuedTone = 'waits' | 'held' | 'blocked';

/**
 * Why a queued step has not started. A failed, dropped or unknown dependency never finishes
 * (§10.10) — it stays queued until *Start now*, so it is said before the fleet-wide holds.
 * Then the holds (paused, budget), then the unfinished dependencies, then the slots.
 */
export function queuedLine(step: FleetStep, fleet: FleetState): { tone: QueuedTone; text: string } {
  const deps = step.afterKeys.map((k) => ({ key: k, step: fleet.steps.find((s) => s.key === k) }));
  const dead = deps.filter((d) => !d.step || d.step.state === 'failed' || d.step.state === 'dropped');
  if (dead.length > 0) {
    const names = dead.map((d) => d.step?.step.name ?? 'an unknown step');
    return { tone: 'blocked', text: `Won't start on its own: ${joinNames(names)} did not finish` };
  }
  if (fleet.paused) return { tone: 'held', text: 'Held: fleet paused' };
  if (fleet.meters.tokensUsed >= fleet.meters.tokenBudget) return { tone: 'held', text: 'Held: budget reached' };
  const waiting = deps.filter((d) => d.step && d.step.state !== 'done').map((d) => d.step!.step.name);
  if (waiting.length > 0) return { tone: 'waits', text: `Starts when ${joinNames(waiting)} finish` };
  if (fleet.meters.active >= fleet.meters.maxParallel) return { tone: 'waits', text: 'Waits for a free slot' };
  return { tone: 'waits', text: 'Starting…' };
}

/** *Start now* refused (FR-16): `ORCH_LIMIT_REACHED` says which limit; anything else, the core's words. */
export function startNowRefusal(error: AppError, meters: FleetMeters): string {
  if (error.code === 'ORCH_LIMIT_REACHED') {
    const limit = (error.detail as { limit?: unknown } | null | undefined)?.limit;
    if (limit === 'parallel') return `All ${meters.maxParallel} parallel slots are busy`;
    if (limit === 'budget') return 'Token budget reached';
  }
  return error.message;
}

/** A needs-you card's command block: a shell command gets a `$` prompt (the Overview's reading). */
export function fleetAskBlock(toolName: string, line: AskLine): string {
  if (line.code === '') return line.lead;
  return toolName.trim() === 'Bash' ? `$ ${line.code}` : `${line.lead} ${line.code}`;
}

function compactLines(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1) : Math.round(k)}K`;
}

/** `+97 −31 · 7 files` off the child's working tree; null when unknown or clean. */
export function fleetDiffLine(derived: SessionDerived | undefined): { added: string; deleted: string; files: string } | null {
  if (!derived || derived.fileCount === null || derived.fileCount <= 0) return null;
  if (derived.addedLines === null || derived.deletedLines === null) return null;
  const n = derived.fileCount;
  return { added: `+${compactLines(derived.addedLines)}`, deleted: `−${compactLines(derived.deletedLines)}`, files: `${n} ${n === 1 ? 'file' : 'files'}` };
}

/** The child's context bar + figure (`134K`); null with no window to measure against. */
export function fleetContext(child: Pick<SessionMeta, 'contextUsedTokens' | 'contextLimitTokens'> | null): { fraction: number; label: string } | null {
  if (!child || child.contextLimitTokens <= 0) return null;
  return { fraction: ratio(child.contextUsedTokens, child.contextLimitTokens), label: formatContextTokens(child.contextUsedTokens) };
}

// ---------- the Conductor's conducting block ----------

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** *Watching 2 sessions · 1 of 5 done* — live children, then done of every painted step. */
export function watchingLine(cards: readonly FleetCard[]): string | null {
  if (cards.length === 0) return null;
  const live = cards.filter((c) => c.kind === 'active' || c.kind === 'needsYou').length;
  const done = cards.filter((c) => c.kind === 'done').length;
  const tally = `${done} of ${cards.length} done`;
  return live > 0 ? `Watching ${plural(live, 'session')} · ${tally}` : tally;
}

/** One inline *<child> needs you · Open* notice per blocked child. */
export function needsYouNotices(cards: readonly FleetCard[]): { sessionId: SessionId; name: string; ask: FleetAsk }[] {
  return cards
    .filter((c) => c.kind === 'needsYou' && c.child !== null && c.ask !== null)
    .map((c) => ({ sessionId: c.child!.id, name: c.step.step.name, ask: c.ask! }));
}

// ---------- the calm row (Figma 63 "Conducting — calm") ----------

/** A child that needs you is forced open; any other row opens by the user's toggle. */
export function fleetRowOpen(card: FleetCard, toggled: ReadonlySet<string>): boolean {
  return card.kind === 'needsYou' || toggled.has(card.key);
}

/** `wants to run git push` — the parked ask as one lowercase line. */
export function fleetAskPreview(line: AskLine): string {
  const lead = line.lead.charAt(0).toLowerCase() + line.lead.slice(1);
  return line.code === '' ? lead : `${lead} ${line.code}`;
}

/** The collapsed row's single line: what it is doing, asking, waiting for, or why it failed. */
export function fleetRowPreview(card: FleetCard, live: { activity?: string; ask?: string; queued?: string }): string {
  switch (card.kind) {
    case 'active':
      return live.activity || 'Working…';
    case 'needsYou':
      if (card.ask === 'question') return 'Asked you a question';
      return live.ask || 'Needs you';
    case 'done':
      return 'Finished';
    case 'failed':
      return card.step.error?.message ?? 'Failed';
    case 'queued':
      return live.queued ?? 'Queued';
  }
}

/** The row's right-hand figure: live elapsed, `done 6m`, `queued`, `failed`. */
export function fleetRowTime(card: FleetCard, now: number, since: number | undefined): string {
  const { kind, child } = card;
  if (kind === 'active') return child ? formatElapsed(now - (since ?? child.startedAt)) : 'starting';
  if (kind === 'needsYou') return child ? formatRelativeTime(child.lastActivityAt, now) : 'needs you';
  if (kind === 'done') return child ? `done ${formatRelativeTime(child.lastActivityAt, now)}` : 'done';
  return kind === 'failed' ? 'failed' : 'queued';
}

/** `+97 −31 · 7 files · 134K tokens`; parts that are unknown are left out. */
export function fleetMetaLine(derived: SessionDerived | undefined, child: SessionMeta | null): string {
  const diff = fleetDiffLine(derived);
  const ctx = fleetContext(child);
  const parts = [diff ? `${diff.added} ${diff.deleted}` : null, diff?.files ?? null, ctx ? `${ctx.label} tokens` : null];
  return parts.filter((p): p is string => p !== null).join(' · ');
}

/** The Conductor's one collapsed line: `Spawned 5 sessions` + `3 started · 1 queued · 1 done`. */
export function conductorSummary(cards: readonly FleetCard[]): { title: string; detail: string } {
  const c = fleetCounts(cards);
  const parts = [
    c.running + c.needsYou > 0 ? `${c.running + c.needsYou} started` : null,
    c.queued > 0 ? `${c.queued} queued` : null,
    c.done > 0 ? `${c.done} done` : null,
    c.failed > 0 ? `${c.failed} failed` : null,
  ];
  return { title: `Spawned ${plural(cards.length, 'session')}`, detail: parts.filter((p): p is string => p !== null).join(' · ') };
}
