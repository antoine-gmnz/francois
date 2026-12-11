// FRAN-60 (TC-12, Figma T2 · Transcript / Focus 391:40768 + Folding rules
// 391:41346) — "fold the work, keep the answer". Pure: one turn's blocks in,
// the segments Focus draws out, plus the work line's summary. No DOM, no clock
// of its own — `now` and the watched span come from the caller.
//
// Built for the two tickets that sit on top of it: FRAN-62's density switch is
// the `density` option (Detailed = today's layout, untouched), and FRAN-61's
// turn digests read the same `WorkSummary` a finished turn already carries.

import type { ConversationBlock, ToolConversationBlock } from '../../../contract/conversation-view';
import { thinkingDurationMs } from './thinking-blocks';
import { isFailedStep, toolRunLength } from './tool-runs';
import { DEFAULT_DENSITY, type TranscriptDensity } from '../../lib/densityStore';
import { formatTurnDuration, turnStartedAt, type TranscriptItem, type TurnBlock } from './transcript-turns';

// FRAN-62: the density lives in src/lib (the shortcut, palette and Settings read it too).
export { DEFAULT_DENSITY, type TranscriptDensity } from '../../lib/densityStore';

/** The step dots preview how many steps folded — capped so 30 never overflow. */
export const MAX_WORK_DOTS = 8;

export interface FoldOptions {
  density?: TranscriptDensity;
  /** Whether the turn is still streaming — the worked span then runs to `now`. */
  live: boolean;
  now: number;
  /** Block ids the user opened while they were outside the work line: they stay where they are. */
  pinned?: ReadonlySet<string>;
  /** Block ids the renderer draws as something else (the latest plan card, an orchestrator row). */
  keep?: ReadonlySet<string>;
  /** Watched start/end of the turn — live blocks carry no stamp, so the renderer times what it saw. */
  startedAt?: number;
  endedAt?: number;
}

/** A folded step and its index in the turn (thinking durations are read off neighbours). */
export interface FoldedStep {
  block: Extract<TurnBlock, { kind: 'tool' | 'thinking' }>;
  index: number;
}

export interface WorkSummary {
  /** Calls folded — a compacted row counts every call it stands for; a thought counts one. */
  steps: number;
  dots: number;
  /** `Worked {d}`; null when no span can be claimed (then it reads "Worked"). */
  durationMs: number | null;
  thoughts: number;
  /** Total of the thoughts that could be timed; null when none could. */
  thoughtMs: number | null;
  /** Distinct files read / edited. */
  reads: number;
  edits: number;
  /** Shell calls. */
  commands: number;
  searches: number;
  others: number;
  added: number;
  removed: number;
}

export type FoldSegment =
  | { kind: 'block'; block: TurnBlock; index: number; failed: boolean }
  | { kind: 'work'; steps: FoldedStep[]; summary: WorkSummary };

export interface FoldedTurn {
  segments: FoldSegment[];
  /** The work line's summary; null when nothing folded (or in Detailed). */
  summary: WorkSummary | null;
}

const READ_TOOLS = new Set(['Read', 'NotebookRead']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'WebSearch', 'ToolSearch']);
const LINE_CHANGE_META = /^\+(\d+)\s+[−-](\d+)$/;

/**
 * Fold one turn. Focus keeps visible: prose, subagent dispatches, the step in
 * flight (tool or thinking), any failed step, whatever the user opened, and
 * whatever the caller holds out (`keep`). Everything else — settled tool calls
 * and settled thoughts — goes into ONE work line per turn, so a 30-step turn
 * reads as one line however its prose interleaves.
 *
 * The line sits right before the first live step (the mock: "Worked …" over
 * "Running …"); with nothing live, where the last folded step was — so the
 * answer that followed the work still reads under it.
 */
export function foldTurn(blocks: readonly TurnBlock[], opts: FoldOptions): FoldedTurn {
  const density = opts.density ?? DEFAULT_DENSITY;
  const visible = (b: TurnBlock, index: number, failed = false): FoldSegment => ({ kind: 'block', block: b, index, failed });
  if (density === 'detailed') {
    return { segments: blocks.map((b, i) => visible(b, i, b.kind === 'tool' && isFailedStep(b))), summary: null };
  }

  const steps: FoldedStep[] = [];
  const shown: FoldSegment[] = [];
  let lastFoldedAt = -1; // position in `shown` the line goes before
  let firstLiveAt = -1;
  blocks.forEach((b, index) => {
    const failed = b.kind === 'tool' && isFailedStep(b);
    const foldable =
      (b.kind === 'tool' || b.kind === 'thinking') &&
      !b.isStreaming &&
      !failed &&
      !(opts.pinned?.has(b.blockId) ?? false) &&
      !(opts.keep?.has(b.blockId) ?? false);
    if (foldable) {
      steps.push({ block: b, index });
      lastFoldedAt = shown.length;
      return;
    }
    if (firstLiveAt === -1 && b.isStreaming && (b.kind === 'tool' || b.kind === 'thinking')) firstLiveAt = shown.length;
    shown.push(visible(b, index, failed));
  });
  if (steps.length === 0) return { segments: shown, summary: null };

  const summary = summarize(blocks, steps, opts);
  const at = firstLiveAt !== -1 ? firstLiveAt : lastFoldedAt;
  shown.splice(at, 0, { kind: 'work', steps, summary });
  return { segments: shown, summary };
}

function summarize(blocks: readonly TurnBlock[], steps: FoldedStep[], opts: FoldOptions): WorkSummary {
  const reads = new Set<string>();
  const edits = new Set<string>();
  let count = 0;
  let thoughts = 0;
  let thoughtMs: number | null = null;
  let commands = 0;
  let searches = 0;
  let others = 0;
  let added = 0;
  let removed = 0;
  for (const { block: b, index } of steps) {
    if (b.kind === 'thinking') {
      count++;
      thoughts++;
      const ms = thinkingDurationMs(blocks, index);
      if (ms !== null) thoughtMs = (thoughtMs ?? 0) + ms;
      continue;
    }
    const n = toolRunLength(b);
    count += n;
    if (READ_TOOLS.has(b.tool)) reads.add(b.summary);
    else if (EDIT_TOOLS.has(b.tool)) edits.add(b.summary);
    else if (SHELL_TOOLS.has(b.tool)) commands += n;
    else if (SEARCH_TOOLS.has(b.tool)) searches += n;
    else others += n;
    const delta = lineDelta(b);
    if (delta !== null) {
      added += delta[0];
      removed += delta[1];
    }
  }
  return {
    steps: count,
    dots: Math.min(count, MAX_WORK_DOTS),
    durationMs: workedMs(blocks, opts),
    thoughts,
    thoughtMs,
    reads: reads.size,
    edits: edits.size,
    commands,
    searches,
    others,
    added,
    removed,
  };
}

function lineDelta(b: ToolConversationBlock): [number, number] | null {
  const m = b.meta !== undefined ? LINE_CHANGE_META.exec(b.meta) : null;
  return m === null ? null : [Number(m[1]), Number(m[2])];
}

/**
 * The turn's span: its first stamp (else the watched start) to its last stamp
 * (else the watched end) — or to `now` while it streams. Null when neither end
 * can be claimed; clamped at 0 like the header's span.
 */
function workedMs(blocks: readonly TurnBlock[], opts: FoldOptions): number | null {
  let first: number | undefined;
  let last: number | undefined;
  for (const b of blocks) {
    if (b.at === undefined) continue;
    first ??= b.at;
    last = b.at;
  }
  const start = first ?? opts.startedAt;
  if (start === undefined) return null;
  const end = opts.live ? opts.now : (opts.endedAt !== undefined && (last === undefined || opts.endedAt > last) ? opts.endedAt : last);
  if (end === undefined) return null;
  return Math.max(0, end - start);
}

/** `thought 6s · read 1 file · edited 2 files · ran 3 commands` — the kinds that happened, in that order. */
export function workSummaryParts(s: WorkSummary): string[] {
  const parts: string[] = [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (s.thoughts > 0) parts.push(s.thoughtMs !== null ? `thought ${formatTurnDuration(s.thoughtMs)}` : 'thought');
  if (s.reads > 0) parts.push(`read ${plural(s.reads, 'file', 'files')}`);
  if (s.edits > 0) parts.push(`edited ${plural(s.edits, 'file', 'files')}`);
  if (s.commands > 0) parts.push(`ran ${plural(s.commands, 'command', 'commands')}`);
  if (s.searches > 0) parts.push(plural(s.searches, 'search', 'searches'));
  if (s.others > 0) parts.push(plural(s.others, 'other step', 'other steps'));
  return parts;
}

/** `Worked 1m 12s`, or plain `Worked` when the span cannot be claimed. */
export function workedLabel(s: WorkSummary): string {
  return s.durationMs === null ? 'Worked' : `Worked ${formatTurnDuration(s.durationMs)}`;
}

const ERROR_LINE_MAX = 160;

/** A failed step's first line of error output: first non-blank line, trimmed, capped. */
export function firstErrorLine(text: string | undefined): string | null {
  if (text === undefined) return null;
  const line = text.split(/\r?\n/).find((l) => l.trim() !== '');
  if (line === undefined) return null;
  const t = line.trim();
  return t.length <= ERROR_LINE_MAX ? t : `${t.slice(0, ERROR_LINE_MAX - 1)}…`;
}

// ---------- FRAN-61 (TC-13): finished turns become one-line digests ----------
//
// Figma T2 · "Earlier turns" 391:41146: after the next prompt, a finished
// exchange — a prompt and everything up to the next one, replies and cards
// alike — folds to `▸ ask · mark · outcome · time`, and the digests gather
// under one quiet `EARLIER · N turns · 9:41 – 10:31` label. Derived from the
// rendered items alone, so a page paged in from history arrives folded.

/** One chip of a digest's outcome. `pass` is the green "it worked" (tests pass, PR opened). */
export interface DigestChip {
  tone: 'add' | 'del' | 'pass' | 'plain';
  text: string;
}

export interface TurnDigest {
  /** The prompt's block id — the exchange's identity, and the key the open set uses. */
  promptId: string;
  /** The prompt's first non-blank line, whitespace collapsed; the row ellipses it. */
  ask: string;
  /** The prompt's stamp; null on a transcript written before stamps. */
  at: number | null;
  outcome: DigestChip[];
  /** The assistant's last prose, for the hover preview; null when it said nothing. */
  preview: string | null;
}

export type TranscriptEntry =
  | { kind: 'item'; item: TranscriptItem; index: number }
  | { kind: 'earlier'; key: string; count: number; from: number | null; to: number | null }
  | { kind: 'digest'; digest: TurnDigest; open: boolean };

export interface TranscriptFoldOptions {
  density?: TranscriptDensity;
  /** Prompt ids the user reopened — drawn in place, behind their digest row. */
  opened: ReadonlySet<string>;
  /** Block ids the host draws as something else (the orchestrator's approval card): their exchange never folds. */
  hold?: ReadonlySet<string>;
}

/**
 * Lay the transcript out for Focus. An exchange folds when a later prompt
 * exists, nothing in it streams, nothing in it waits on the user (a pending
 * approval or question), it does not end on an unresolved error, and it holds
 * nothing the host draws itself. A window that opens mid-exchange leaves that
 * headless fragment as it is — it has no ask to state.
 *
 * Consecutive folded exchanges share one label; an exchange that cannot fold
 * splits the group. A reopened exchange stays INSIDE its group, under its own
 * digest row (now the ▾ header that folds it back), so opening one never
 * re-labels or moves the rows above it.
 */
export function foldTranscript(items: readonly TranscriptItem[], opts: TranscriptFoldOptions): TranscriptEntry[] {
  const pass = (from: number, to: number): TranscriptEntry[] => items.slice(from, to).map((item, i) => ({ kind: 'item', item, index: from + i }));
  if ((opts.density ?? DEFAULT_DENSITY) === 'detailed') return pass(0, items.length);

  const starts: number[] = [];
  items.forEach((it, i) => {
    if (it.kind === 'turn' && it.role === 'user') starts.push(i);
  });
  const head = starts[0] ?? items.length;
  const out: TranscriptEntry[] = pass(0, head);
  let group: { label: Extract<TranscriptEntry, { kind: 'earlier' }>; body: TranscriptEntry[] } | null = null;
  const closeGroup = () => {
    if (group === null) return;
    out.push(group.label, ...group.body);
    group = null;
  };

  starts.forEach((start, k) => {
    const end = starts[k + 1];
    if (end === undefined || !canFold(items.slice(start, end), opts.hold)) {
      closeGroup();
      out.push(...pass(start, end ?? items.length));
      return;
    }
    const digest = digestExchange(items.slice(start, end));
    const open = opts.opened.has(digest.promptId);
    if (group === null) group = { label: { kind: 'earlier', key: `earlier:${digest.promptId}`, count: 0, from: null, to: null }, body: [] };
    const g: { label: Extract<TranscriptEntry, { kind: 'earlier' }>; body: TranscriptEntry[] } = group;
    g.label.count++;
    if (digest.at !== null) {
      g.label.from ??= digest.at;
      g.label.to = digest.at;
    }
    g.body.push({ kind: 'digest', digest, open });
    if (open) g.body.push(...pass(start, end));
  });
  closeGroup();
  return out;
}

/** Every block of an exchange, in order — turn blocks and cards alike. */
function exchangeBlocks(items: readonly TranscriptItem[]): ConversationBlock[] {
  return items.flatMap((it): ConversationBlock[] => (it.kind === 'turn' ? it.blocks : [it.block]));
}

function canFold(items: readonly TranscriptItem[], hold: ReadonlySet<string> | undefined): boolean {
  let unresolved = false;
  for (const b of exchangeBlocks(items)) {
    if (b.isStreaming) return false;
    if (hold?.has(b.blockId) === true) return false;
    if ((b.kind === 'permission' || b.kind === 'question') && b.state === 'pending') return false;
    // An error is resolved once the work went on past it: a later step that
    // settled cleanly. Prose alone ("tests fail, I stopped") does not resolve it.
    if (b.kind === 'tool') unresolved = isFailedStep(b);
    else if (b.kind === 'notice' && b.tone === 'error') unresolved = true;
    else if (b.kind === 'assistant' && b.outcome === 'error') unresolved = true;
  }
  return !unresolved;
}

function digestExchange(items: readonly TranscriptItem[]): TurnDigest {
  const prompt = items[0]!;
  if (prompt.kind !== 'turn') throw new Error('an exchange opens on a prompt');
  const blocks = exchangeBlocks(items.slice(1));
  const first = prompt.blocks[0];
  const askLine = first?.kind === 'user' ? (first.text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '') : '';
  let preview: string | null = null;
  for (let i = blocks.length - 1; i >= 0 && preview === null; i--) {
    const b = blocks[i]!;
    if (b.kind === 'assistant' && b.text.trim() !== '') preview = b.text.trim();
  }
  return {
    promptId: prompt.turnId,
    ask: askLine.trim().replace(/\s+/g, ' '),
    at: turnStartedAt(prompt),
    outcome: digestOutcome(blocks),
    preview,
  };
}

const TEST_RUNNER = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|npx\s+(?:vitest|jest)|vitest|jest|cargo\s+(?:test|nextest)|pytest|go\s+test|dotnet\s+test|mvn\s+(?:\S+\s+)*test|\.?\/?gradlew?\s+test|rspec|mix\s+test)\b/;
const PR_COMMAND = /^(?:gh\s+pr\s+create|glab\s+mr\s+create)\b/;
/** The core caps a shell summary at 60 characters (tools.rs `summary_command`); at the cap the tail is unknown. */
const SHELL_SUMMARY_CAP = 60;

/** `cd x && FOO=1 cmd args` → `cmd args`: the last `&&` link, leading env assignments dropped. */
function lastLink(cmd: string): string {
  const links = cmd.split('&&');
  return links[links.length - 1]!.trim().replace(/^(?:\w+=\S*\s+)+/, '');
}

/**
 * What a settled shell step proves. "tests pass" only when a test runner is in
 * command position as the LAST thing the line ran — its exit status is then
 * the step's — so a pipe, `;` or `||` after it, a runner merely named
 * (`cat vitest.config.ts`) or a summary cut at the cap claims nothing.
 */
function shellCheck(b: ToolConversationBlock): 'pr' | 'tests' | null {
  const cmd = b.summary.trim();
  if (cmd.length >= SHELL_SUMMARY_CAP || /[|;]/.test(cmd)) return null;
  const link = lastLink(cmd);
  if (PR_COMMAND.test(link)) return 'pr';
  if (TEST_RUNNER.test(link)) return 'tests';
  return null;
}

/**
 * The digest's outcome — the last telling figure of the turn. Lines changed
 * (`+48`, `−3`) by its edits — a Write's meta is its line count, not a delta,
 * so it adds nothing, as on the work line — then whichever check came LAST: a
 * pull request opened, or a test run that did not fail ("tests pass", green —
 * never claimed on anything weaker). With neither change nor check, the last
 * figure the answer stated (`14 call sites`). Nothing to claim reads nothing.
 */
export function digestOutcome(blocks: readonly ConversationBlock[]): DigestChip[] {
  let added = 0;
  let removed = 0;
  let check: DigestChip | null = null;
  let lastProse = '';
  for (const b of blocks) {
    if (b.kind === 'assistant') {
      if (b.text.trim() !== '') lastProse = b.text;
      continue;
    }
    if (b.kind !== 'tool' || b.isStreaming) continue;
    const delta = lineDelta(b);
    if (delta !== null) {
      added += delta[0];
      removed += delta[1];
    }
    if (!SHELL_TOOLS.has(b.tool)) continue;
    const kind = shellCheck(b);
    const failed = isFailedStep(b);
    if (kind === 'pr' && !failed) check = { tone: 'pass', text: 'PR opened' };
    else if (kind === 'tests') check = failed ? null : { tone: 'pass', text: 'tests pass' };
  }
  const chips: DigestChip[] = [];
  if (added > 0) chips.push({ tone: 'add', text: `+${added}` });
  if (removed > 0) chips.push({ tone: 'del', text: `−${removed}` });
  if (check !== null) chips.push(check);
  if (chips.length > 0) return chips;
  const figure = lastFigure(lastProse);
  return figure === null ? [] : [{ tone: 'plain', text: figure }];
}

const FIGURE = /(?<![\w.,:/#-])(\d{1,3}(?:,\d{3})+|\d+)(?![\d.,:]\w|\d|%)\s+([a-z][a-z-]*)(?:\s+([a-z][a-z-]*))?/gi;
const NOT_A_NOUN = new Set(
  'a an and are as at be but by for from in into is it of on or so than that the then to was were with across over per vs'.split(' '),
);

/**
 * The last `N noun` (or `N word noun`) the text states — `14 call sites`,
 * `3 tests` — outside code. A number followed by a preposition (`line 42 of`),
 * a clock, a version or a percentage is not a figure.
 */
export function lastFigure(text: string): string | null {
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  let found: string | null = null;
  for (const m of plain.matchAll(FIGURE)) {
    const [, n, w1, w2] = m;
    if (NOT_A_NOUN.has(w1!.toLowerCase())) continue;
    found = w2 !== undefined && !NOT_A_NOUN.has(w2.toLowerCase()) ? `${n} ${w1} ${w2}` : `${n} ${w1}`;
  }
  return found;
}
