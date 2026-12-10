// FRAN-60 (TC-12, Figma T2 · Transcript / Focus 391:40768 + Folding rules
// 391:41346) — "fold the work, keep the answer". Pure: one turn's blocks in,
// the segments Focus draws out, plus the work line's summary. No DOM, no clock
// of its own — `now` and the watched span come from the caller.
//
// Built for the two tickets that sit on top of it: FRAN-62's density switch is
// the `density` option (Detailed = today's layout, untouched), and FRAN-61's
// turn digests read the same `WorkSummary` a finished turn already carries.

import type { ToolConversationBlock } from '../../../contract/conversation-view';
import { thinkingDurationMs } from './thinking-blocks';
import { isFailedStep, toolRunLength } from './tool-runs';
import { formatTurnDuration, type TurnBlock } from './transcript-turns';

export type TranscriptDensity = 'focus' | 'detailed';
export const DEFAULT_DENSITY: TranscriptDensity = 'focus';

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
