// FRAN-88 (FV-4) — the pure half of the Fleet's timeline (Figma 60c 435:46289, 60d 439:46659): what
// each step's row draws, the axis, the links and the words of the head. FleetTimeline.tsx paints it.
// Positions are fractions of the time span, never pixels; nothing here reads a clock.
//
// A date that is not known is never replaced by a guess: the row says less. Three can be missing:
// a turn's or a wait's start after a reload of the window, a step's end on an old fleet, and a
// session's start after a restart of the app, when the core sets it to the time of the load.

import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { stepDeadDeps, type FleetCard } from '../../lib/fleet-cards';
import type { StateKind } from '../../ui/state-kind';
import { cardStateKind, queuedWait } from './fleet-card-view';
import { fleetCounts } from './fleet-view';

export interface FleetTimelineInput {
  fleet: FleetState;
  cards: readonly FleetCard[];
  sessions: readonly SessionMeta[];
  runningSince: ReadonlyMap<SessionId, number>;
  waitingSince: ReadonlyMap<SessionId, number>;
  now: number;
}

/** `turn` and `waiting` are solid: the part under way. The others are pale. */
export type TimelineTone = 'session' | 'turn' | 'waiting' | 'done' | 'failed';

export interface TimelineBar {
  tone: TimelineTone;
  from: number;
  to: number;
}

/** What a row says when it has no bar to draw; `at` null ⇒ its moment is unknown too. */
export interface TimelineMark {
  at: number | null;
  text: string;
}

export interface TimelineRow {
  key: string;
  number: number;
  name: string;
  kind: FleetCard['kind'];
  icon: StateKind;
  bars: TimelineBar[];
  mark: TimelineMark | null;
  /** The whole row in words: its state never rests on a colour. */
  label: string;
}

export interface TimelineTick {
  at: number;
  /** Null when the label of "now" would cover it. */
  label: string | null;
}

/** A dependency of a queued step. `from` and `to` are row indices. */
export interface TimelineLink {
  from: number;
  to: number;
  /** One vertical line per queued step; those that would overlap take different lanes. */
  lane: number;
  /** `time`: leaves the "now" line. `queue`: leaves the chip of a step queued itself. */
  side: 'time' | 'queue';
  /** That dependency failed: the step will not start on its own. */
  blocked: boolean;
}

export interface FleetTimeline {
  rows: TimelineRow[];
  ticks: TimelineTick[];
  /** The label of the "now" line, at the end of the axis; null once every step has settled. */
  now: string | null;
  links: TimelineLink[];
  done: string;
  next: string | null;
}

export function fleetTimeline(input: FleetTimelineInput): FleetTimeline {
  const { fleet, cards, sessions } = input;
  const root = sessions.find((s) => s.id === fleet.orchestratorId);
  const now = latest(input);
  const drawn = cards.map((card) => drawStep(card, input, root?.startedAt, now));

  const live = !settled(cards);
  // jira-epic-cohorte (brief 74): an epic runs for days, and its steps are merged rather than done.
  const epic = fleet.steps.some((s) => s.step.ticket !== undefined);
  const clock = epic ? axisDays : axisTime;
  const dates = drawn.flatMap(({ bars, mark }) => [...bars.flatMap((b) => [b.from, b.to]), ...(mark && mark.at !== null ? [mark.at] : [])]);
  if (live) dates.push(now);
  // The orchestrator's start is the 0:00 of the session header's clock, unless a step is older.
  const origin = Math.min(...dates, ...(root ? [root.startedAt] : []));
  const span = dates.length > 0 ? Math.max(SEC, Math.max(...dates) - origin) : 0;
  const place = (t: number) => (span > 0 ? (t - origin) / span : 0);

  const rows = cards.map((card, i): TimelineRow => {
    const { bars, mark } = drawn[i];
    const times = bars.map((b) => BAR_WORDS[b.tone](clock(b.from - origin), clock(b.to - origin)));
    return {
      key: card.key,
      number: card.number,
      name: card.step.step.name,
      kind: card.kind,
      icon: cardStateKind(card),
      bars: bars.map((b) => ({ tone: b.tone, from: place(b.from), to: place(b.to) })),
      mark: mark && { at: mark.at === null ? null : place(mark.at), text: mark.text },
      label: [`Step ${card.number}, ${card.step.step.name}: ${stateWords(card, fleet, cards)}`, ...times].join(', '),
    };
  });

  return {
    rows,
    ticks: axisTicks(span, live, clock),
    now: live ? clock(span) : null,
    links: timelineLinks(cards),
    done: `${fleetCounts(cards).done} of ${cards.length} ${epic ? 'merged' : 'done'}`,
    next: nextStep(fleet, cards, sessions, epic),
  };
}

// ---------- one step, in epoch ms ----------

type Drawn = Pick<TimelineRow, 'bars' | 'mark'>;

const says = (text: string, at: number | null): Drawn => ({ bars: [], mark: { at, text } });

function drawStep(card: FleetCard, input: FleetTimelineInput, rootStart: number | undefined, now: number): Drawn {
  const { child, kind, step } = card;
  const start = sessionStart(card, rootStart);
  switch (kind) {
    case 'queued':
      return { bars: [], mark: null };
    case 'active':
      return child ? openBars('turn', start, input.runningSince.get(child.id), now) : says(step.sessionId ? 'running' : 'starting', now);
    case 'needsYou':
      return openBars('waiting', start, child ? input.waitingSince.get(child.id) : undefined, now);
    case 'failed':
      return step.sessionId ? settledBar('failed', start, step.endedAt) : says('did not start', step.endedAt ?? null);
    case 'done':
      return settledBar('done', start, step.endedAt);
  }
}

/** The session so far, then the part under way — whichever of the two is dated. */
function openBars(tone: 'turn' | 'waiting', start: number | undefined, since: number | undefined, now: number): Drawn {
  const turn = since === undefined ? now : Math.max(since, start ?? since);
  const bars: TimelineBar[] = [
    { tone: 'session', from: start ?? turn, to: turn },
    { tone, from: turn, to: now },
  ];
  const drawn = bars.filter((b) => b.to > b.from);
  return drawn.length > 0 ? { bars: drawn, mark: null } : says(tone === 'turn' ? 'running' : 'waiting', now);
}

function settledBar(tone: 'done' | 'failed', start: number | undefined, end: number | undefined): Drawn {
  if (start === undefined) return says(tone, end ?? null);
  if (end === undefined) return says(`${tone}, end unknown`, start);
  return { bars: [{ tone, from: start, to: end }], mark: null };
}

/**
 * When the step's session was created, or undefined when its `startedAt` says something else: after
 * a restart the core sets it to the time of the load, the same for the orchestrator and all its
 * children. A child is always created after its orchestrator, so one that is not was reloaded.
 */
function sessionStart({ child, step }: FleetCard, rootStart: number | undefined): number | undefined {
  if (!child) return undefined;
  if (rootStart !== undefined && child.startedAt <= rootStart) return undefined;
  if (step.endedAt !== undefined && child.startedAt >= step.endedAt) return undefined;
  return child.startedAt;
}

/** `now`, or the latest date known: between two ticks, the clock is behind what just happened. */
function latest({ cards, runningSince, waitingSince, now }: FleetTimelineInput): number {
  const dates = cards.flatMap(({ child, step }) => [step.endedAt, child?.startedAt, child && runningSince.get(child.id), child && waitingSince.get(child.id)]);
  return Math.max(now, ...dates.filter((d) => typeof d === 'number'));
}

const settled = (cards: readonly FleetCard[]) => cards.every((c) => c.kind === 'done' || c.kind === 'failed');

// ---------- the axis ----------

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const STEPS = [
  ...[1, 2, 5, 10, 15, 30].map((n) => n * SEC),
  ...[1, 2, 5, 10, 15, 30].map((n) => n * MIN),
  ...[1, 2, 3, 6, 12, 24].map((n) => n * HOUR),
];
const MAX_INTERVALS = 4;
/** The share of the axis the label of "now" keeps for itself, at its end. */
const NOW_LABEL_SHARE = 0.2;

/** One graduation per round duration, five at most, from 0:00. `live` ⇒ "now" is labelled at the end. */
export function axisTicks(span: number, live: boolean, clock: (ms: number) => string = axisTime): TimelineTick[] {
  if (span <= 0) return [];
  const step = STEPS.find((s) => span / s <= MAX_INTERVALS) ?? Math.ceil(span / DAY / MAX_INTERVALS) * DAY;
  const ticks: TimelineTick[] = [];
  for (let t = 0; t <= span; t += step) {
    const at = t / span;
    ticks.push({ at, label: live && at > 1 - NOW_LABEL_SHARE ? null : clock(t) });
  }
  return ticks;
}

/** `0:00`, `12:40`, `1:00:05`. */
export function axisTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / SEC));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
}

/** An epic's axis: `axisTime` under a day, then days and hours — `2d 4h` (brief 74). */
export function axisDays(ms: number): string {
  if (ms < DAY) return axisTime(ms);
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

// ---------- the links ----------

/** The rows a lane already holds. */
type Span = [top: number, bottom: number];

/** One link per dependency that has a row; a dropped one is told by the head and the card. */
function timelineLinks(cards: readonly FleetCard[]): TimelineLink[] {
  const rowOf = new Map(cards.map((c, i) => [c.key, i]));
  const lanes: Record<TimelineLink['side'], Span[][]> = { time: [], queue: [] };
  const out: TimelineLink[] = [];
  cards.forEach((card, to) => {
    if (card.kind !== 'queued') return;
    const deps = card.step.afterKeys.map((k) => rowOf.get(k)).filter((i) => i !== undefined);
    for (const side of ['time', 'queue'] as const) {
      const from = deps.filter((i) => (cards[i].kind === 'queued') === (side === 'queue'));
      if (from.length === 0) continue;
      const lane = takeLane(lanes[side], Math.min(to, ...from), Math.max(to, ...from));
      for (const i of from) out.push({ from: i, to, lane, side, blocked: cards[i].kind === 'failed' });
    }
  });
  return out;
}

/** The first lane with nothing between these two rows. */
function takeLane(lanes: Span[][], top: number, bottom: number): number {
  const free = lanes.findIndex((spans) => spans.every(([t, b]) => b < top || t > bottom));
  const lane = free === -1 ? lanes.push([]) - 1 : free;
  lanes[lane].push([top, bottom]);
  return lane;
}

// ---------- the words ----------

const BAR_WORDS: Record<TimelineTone, (from: string, to: string) => string> = {
  session: (from) => `session since ${from}`,
  turn: (from) => `current turn since ${from}`,
  waiting: (from) => `waiting since ${from}`,
  done: (from, to) => `from ${from} to ${to}`,
  failed: (from, to) => `from ${from} to ${to}`,
};

/** The painted numbers of those steps that have a row. */
const numbersOf = (keys: readonly string[], cards: readonly FleetCard[]) => cards.filter((c) => keys.includes(c.key)).map((c) => String(c.number));

function stateWords({ kind, ask, step }: FleetCard, fleet: FleetState, cards: readonly FleetCard[]): string {
  switch (kind) {
    case 'active':
      return step.sessionId ? 'running' : 'starting';
    case 'needsYou':
      return ask === 'question' ? 'waiting for your answer' : 'waiting for your approval';
    case 'done':
      return 'done';
    case 'failed':
      return step.sessionId ? 'failed' : 'failed, did not start';
    case 'queued': {
      const after = numbersOf(step.afterKeys, cards);
      const blocked = stepDeadDeps(step, fleet).length > 0;
      return `queued${blocked ? ", won't start on its own" : ''}${after.length > 0 ? `, after ${after.join(' · ')}` : ''}`;
    }
  }
}

/** What the next step waits on: the first queued one that can still start by itself, else the first. */
function nextStep(fleet: FleetState, cards: readonly FleetCard[], sessions: readonly SessionMeta[], epic: boolean): string | null {
  const queued = cards.filter((c) => c.kind === 'queued');
  const card = queued.find((c) => stepDeadDeps(c.step, fleet).length === 0) ?? queued[0];
  if (!card) return null;
  // An epic's ticket is named by its key (brief 74: *ORB-417 starts when 2 is merged*).
  const name = card.step.step.ticket?.ref.key ?? card.step.step.name;
  const { deps, note, blocked } = queuedWait(card.step, fleet, sessions);
  if (blocked) {
    const dead = deps.filter((d) => d.gone !== null).map((d) => numbersOf([d.key], cards)[0] ?? d.name);
    return `${name} won't start: ${dead.join(' · ')} did not finish`;
  }
  if (note !== null) return `${name} · ${note.charAt(0).toLowerCase()}${note.slice(1)}`;
  const unfinished = card.step.afterKeys.filter((k) => fleet.steps.find((s) => s.key === k)?.state !== 'done');
  const left = numbersOf(unfinished, cards);
  if (epic) return `${name} starts when ${left.join(' · ')} ${left.length === 1 ? 'is' : 'are'} merged`;
  return `${name} starts when ${left.join(' · ')} ${left.length === 1 ? 'finishes' : 'finish'}`;
}
