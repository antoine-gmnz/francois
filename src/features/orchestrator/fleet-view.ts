// orchestrator §8 "60" (Figma 330:31057 "Fleet", 331:30862 "Spawn group", 331:30923 "Waiting")
// — the pure half of the Fleet's meter strip and the Conductor's conducting block, which
// FleetStrip.tsx and ConductingBlock.tsx render. The cards' half is fleet-card-view.ts.
//
// One card per FleetStep in the store's order (plan order, requests in acceptance order); a
// `dropped` step paints nothing. The card's kind joins the step's state with its child's live
// status: a child parked on an approval or a question is *needs you* whatever the step says —
// a `done` step whose child asks again in a later turn included — so the strip, the cards and
// `needsYouCount` (orchestrator-attention.ts) never disagree. Cards are numbered by the fleet's one
// rule (src/lib/fleet-steps: painted position among non-dropped steps), the same the roster's
// `via … · step n` reads — not `step.index`, which a second accepted plan restarts at 1.

import type { AppError, SessionId, SessionMeta } from '../../../contract/common';
import { formatContextTokens } from '../../../contract/conversation-view';
import type { FleetMeters, PlanStep } from '../../../contract/orchestrator';
import type { AskLine } from '../../lib/ask-line';
import type { FleetAsk, FleetCard } from '../../lib/fleet-cards';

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
  const word = (k: FleetCountKey) => (k === 'needsYou' && counts[k] > 1 ? 'need you' : COUNT_WORD[k]);
  return COUNT_ORDER.filter((k) => counts[k] > 0).map((key) => ({ key, label: `${counts[key]} ${word(key)}` }));
}

const ratio = (a: number, b: number) => (b > 0 ? Math.min(1, Math.max(0, a / b)) : 0);

/** *Parallel* `active / maxParallel`. */
export function parallelMeter(m: FleetMeters): { text: string; fraction: number } {
  return { text: `${m.active} / ${m.maxParallel}`, fraction: ratio(m.active, m.maxParallel) };
}

/** Past this many, *Parallel* is a bar rather than one slot per session. */
export const MAX_SLOTS = 8;

/** One slot per parallel session, true = busy; null ⇒ draw the bar. More may run than a limit just lowered. */
export function parallelSlots(m: FleetMeters): boolean[] | null {
  if (m.maxParallel < 1 || m.maxParallel > MAX_SLOTS) return null;
  return Array.from({ length: m.maxParallel }, (_, i) => i < m.active);
}

// ---------- a step's words ----------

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

/** The child's context bar + figure (`134K`); null with no window to measure against. */
export function fleetContext(child: Pick<SessionMeta, 'contextUsedTokens' | 'contextLimitTokens'> | null): { fraction: number; label: string } | null {
  if (!child || child.contextLimitTokens <= 0) return null;
  const used = child.contextUsedTokens;
  // Three digits are precise enough for a card, and leave the file count its room.
  const shown = used >= 100_000 && used < 1_000_000 ? Math.round(used / 1000) * 1000 : used;
  return { fraction: ratio(used, child.contextLimitTokens), label: formatContextTokens(shown) };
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
export function needsYouNotices(cards: readonly FleetCard[]): { stepKey: string; sessionId: SessionId; name: string; ask: FleetAsk }[] {
  return cards
    .filter((c) => c.kind === 'needsYou' && c.child !== null && c.ask !== null)
    .map((c) => ({ stepKey: c.key, sessionId: c.child!.id, name: c.step.step.name, ask: c.ask! }));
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
