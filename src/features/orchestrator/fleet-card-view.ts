// FRAN-85 — the pure half of the fleet cards (Figma 60c 435:45767, 60d 439:46659): the order they
// are painted in, when one must re-render, its clock, its line, and what a queued one waits on.
// FleetPane.tsx lays them out; one FleetCard*.tsx file draws each kind.

import type { PermissionAsk, SessionMeta } from '../../../contract/common';
import { formatElapsed, type ConversationBlock } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { FleetState, FleetStep } from '../../../contract/orchestrator';
import { askLine } from '../../lib/ask-line';
import { deepEqual } from '../../lib/deep-equal';
import { fleetCardKind, stepDeadDeps, type FleetAsk, type FleetCard, type FleetCardKind } from '../../lib/fleet-cards';
import type { RunningStep } from '../../lib/session-steps';
import type { FleetMotion } from './fleet-motion';
import type { StateKind } from '../../ui/state-kind';
import { stepWhere } from './fleet-view';
import { ticketHoldLine } from './ticket-card-view';

// ---------- order ----------

/** Failed and queued steps share a group: neither runs, and both may need a hand. */
export type FleetGroup = 'needsYou' | 'active' | 'pending' | 'done';

const GROUP: Record<FleetCardKind, FleetGroup> = {
  needsYou: 'needsYou',
  active: 'active',
  failed: 'pending',
  queued: 'pending',
  done: 'done',
};

/** The cards by group, in the order the pane paints them; plan order inside each. */
export function fleetCardGroups(cards: readonly FleetCard[]): Record<FleetGroup, FleetCard[]> {
  const groups: Record<FleetGroup, FleetCard[]> = { needsYou: [], active: [], pending: [], done: [] };
  for (const card of cards) groups[GROUP[card.kind]].push(card);
  return groups;
}

// ---------- re-rendering ----------

/**
 * Whether two reads of a step paint the same card. The sessions store keeps a session's identity
 * until that session changes, so the child compares by reference; the step comes off the wire anew
 * on every `fleet.update`, so it compares by value.
 */
export function sameCard(a: FleetCard, b: FleetCard): boolean {
  return a.key === b.key && a.number === b.number && a.kind === b.kind && a.ask === b.ask && a.child === b.child && deepEqual(a.step, b.step);
}

export interface FleetCardProps {
  card: FleetCard;
  /** What the step just did, while its animation plays. */
  motion?: FleetMotion | null;
}

/** `memo`'s comparison for a card: one session's stream re-renders that session's card only. */
export function sameCardProps(a: FleetCardProps, b: FleetCardProps): boolean {
  return sameCard(a.card, b.card) && (a.motion ?? null) === (b.motion ?? null);
}

// ---------- state and clock ----------

const STATE: Record<FleetCardKind, StateKind> = {
  active: 'running',
  needsYou: 'approval',
  done: 'done',
  failed: 'failed',
  queued: 'pending',
};

/** The state glyph of a card, badged on its tile. */
export function cardStateKind(card: { kind: FleetCardKind; ask: FleetAsk | null }): StateKind {
  return card.kind === 'needsYou' && card.ask === 'question' ? 'question' : STATE[card.kind];
}

/** The same, in the words of the strip, for a reader that sees no glyph. */
export function cardStateWords(card: { kind: FleetCardKind }): string {
  if (card.kind === 'needsYou') return 'needs you';
  return card.kind === 'active' ? 'running' : card.kind;
}

/**
 * FRAN-56 (TC-8): the fleet row's provider mark is alive only while its child is
 * writing — a started child whose session is `running`. A step with no child yet,
 * a child parked on you, idle, done or failed keeps a still mark.
 */
export function fleetMarkLive(card: FleetCard): boolean {
  return card.kind === 'active' && card.child?.status === 'running';
}

/**
 * The figure on the right of the head: live elapsed, `waiting 2m`, `done 6m`, `queued`, `failed`.
 * `since` is the start of the turn for a running card, of the wait for one that needs you.
 */
export function fleetCardTime(card: FleetCard, now: number, since: number | undefined): string {
  const { kind, child } = card;
  // FR-14a: when the step ended, as on its bar; the session's last activity on an older fleet.
  const ended = card.step.endedAt ?? child?.lastActivityAt;
  switch (kind) {
    case 'active':
      return child ? formatElapsed(now - (since ?? child.startedAt)) : 'starting';
    case 'needsYou':
      return waitingWords(since, now);
    case 'done': {
      // jira-epic-cohorte FR-44: a ticket's done is its merge.
      const word = card.step.step.ticket ? 'merged' : 'done';
      return ended === undefined ? word : `${word} ${formatRelativeTime(ended, now)}`;
    }
    default:
      return kind;
  }
}

/** FR-22a: a start nobody saw is not made up, so the card then says that it waits and no more. */
function waitingWords(since: number | undefined, now: number): string {
  const ago = since === undefined ? 'now' : formatRelativeTime(since, now);
  return ago === 'now' ? 'waiting' : `waiting ${ago}`;
}

/** How often that figure moves, in ms; null when it is a word. */
export function fleetCardTick({ kind, child, step }: FleetCard): number | null {
  if (kind === 'done') return child || step.endedAt !== undefined ? 30_000 : null;
  return child && (kind === 'active' || kind === 'needsYou') ? 1000 : null;
}

/** The pane's one cadence: its fastest figure's, or slow while the timeline's axis still runs. */
export function fleetTick(cards: readonly FleetCard[]): number | null {
  const ticks = cards.map((c) => fleetCardTick(c) ?? (c.kind === 'failed' || c.kind === 'done' ? null : 30_000));
  const moving = ticks.filter((t) => t !== null);
  return moving.length > 0 ? Math.min(...moving) : null;
}

// ---------- a card's line ----------

/** The hover title of a card's head: where the step runs, and its whole task. */
export function cardTitle({ step: { step } }: FleetCard): string {
  return `${step.name} · ${stepWhere(step)}\n${step.task}`;
}

/** The live line of a running card: its tool and target, or what it is at between two tools. */
export function activeLine(card: FleetCard, step: RunningStep | undefined): { verb: string; target: string } {
  if (step) return { verb: step.tool, target: step.target };
  return { verb: card.step.sessionId ? 'Working…' : 'Starting…', target: '' };
}

/**
 * What an approval wants, after the session's name: `wants to run git push`. The program is the one
 * its rule covers (`Bash(git push:*)`); a command with no such rule, a chained one included, is
 * just *a command*, because its first program would not say what it does.
 */
export function askTitle(ask: PermissionAsk): string {
  const { lead, code } = askLine(ask);
  const verb = lead.charAt(0).toLowerCase() + lead.slice(1);
  if (ask.toolName.trim() !== 'Bash') return code === '' ? verb : `${verb} ${code}`;
  const program = /^Bash\((.+):\*\)$/s.exec(ask.pattern)?.[1];
  return `${verb} ${program ?? 'a command'}`;
}

/** The whole of what is asked for, uncut: the command, the path, or the tool's input when it has neither. */
export function askCommand(ask: PermissionAsk): { prefix: string; text: string } {
  const tool = ask.toolName.trim();
  const input = ask.inputJson.trim();
  return { prefix: tool === 'Bash' ? '$' : tool, text: ask.summary.trim() || (input === '{}' ? '' : input) };
}

export function failedLine(card: FleetCard): string {
  return card.step.error?.message ?? 'Failed';
}

/**
 * The last known line of a finished session: the opening line of the last thing it said, since an
 * agent leads its closing message with the outcome. Null when the blocks hold no such message.
 */
export function lastSaid(blocks: readonly ConversationBlock[]): string | null {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    const line = block.kind === 'assistant' ? firstProseLine(block.text) : null;
    if (line) return line;
  }
  return null;
}

function firstProseLine(markdown: string): string | null {
  let fenced = false;
  for (const raw of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .trim();
    if (/[\p{L}\p{N}]/u.test(line)) return line;
  }
  return null;
}

// ---------- what a queued step waits on ----------

export interface FleetDep {
  key: string;
  name: string;
  state: StateKind;
  /** Why it will never finish, or null while it still can. */
  gone: 'failed' | 'dropped' | 'unknown' | null;
}

export interface QueuedWait {
  deps: FleetDep[];
  /** Why it has not started, when its dependencies do not already say it. */
  note: string | null;
  /** A dependency will never finish: only *Start now* gets it going (§10.10). */
  blocked: boolean;
}

/**
 * The live state of each dependency, and what else holds the step. Read from the fleet's steps, not
 * its cards: a dropped step has no card. A dependency that never finishes is said before the
 * fleet-wide holds (paused, budget), then come the unfinished dependencies, then the slots.
 */
export function queuedWait(step: FleetStep, fleet: FleetState, sessions: readonly SessionMeta[]): QueuedWait {
  const deps = step.afterKeys.map((key): FleetDep => {
    const dep = fleet.steps.find((s) => s.key === key);
    if (!dep) return { key, name: 'unknown step', state: 'failed', gone: 'unknown' };
    const child = dep.sessionId ? sessions.find((s) => s.id === dep.sessionId) : undefined;
    const gone = dep.state === 'failed' || dep.state === 'dropped' ? dep.state : null;
    return { key, name: dep.step.name, state: cardStateKind(fleetCardKind(dep, child)), gone };
  });
  const dead = stepDeadDeps(step, fleet);
  // jira-epic-cohorte §7: a ticket's holds are cohorte's and the cost's, never the token budget's.
  if (step.step.ticket) return { deps, note: ticketHoldLine(step, fleet).text, blocked: dead.length > 0 };
  if (dead.length > 0) {
    const names = joinNames(dead.map((d) => d?.step.name ?? 'an unknown step'));
    return { deps, note: `Won't start on its own: ${names} did not finish`, blocked: true };
  }
  return { deps, note: holdNote(step, fleet), blocked: false };
}

function holdNote(step: FleetStep, fleet: FleetState): string | null {
  const { meters } = fleet;
  if (fleet.paused) return 'Held: fleet paused';
  if (meters.tokensUsed >= meters.tokenBudget) return 'Held: budget reached';
  if (step.afterKeys.some((k) => fleet.steps.find((s) => s.key === k)?.state !== 'done')) return null;
  return meters.active >= meters.maxParallel ? 'Waits for a free slot' : 'Starting…';
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
