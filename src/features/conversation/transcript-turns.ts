// design 9a — the transcript reads as TURNS. Before this, every block was its
// own row with its own glyph, so a reply that ran three tools looked like five
// unrelated lines. A turn is one gutter glyph, one header stating who spoke and
// what the reply cost, and one content column holding the prose and the tool
// rail together.
//
// Pure grouping + derivation only, so the rules are testable without the DOM.
// Runs AFTER compactBlocks (conversation-blocks.ts) and replaces groupToolRuns
// as the transcript's render-item builder.

import type { ToolResultTone } from '../../../contract/common';
import type { ConversationBlock } from '../../../contract/conversation-view';

/** The four block kinds that belong INSIDE a turn — everything else is a card. */
export type TurnBlock = Extract<ConversationBlock, { kind: 'user' | 'assistant' | 'thinking' | 'tool' | 'subagent' }>;

export type TurnRole = 'user' | 'assistant';

export interface TranscriptTurn {
  kind: 'turn';
  /** The lead block's id — stable across re-renders, so it keys the row. */
  turnId: string;
  role: TurnRole;
  blocks: TurnBlock[];
}

/**
 * A block that renders its own chrome at transcript level rather than inside a
 * turn: approval cards, question cards, slash-command output. 9a draws these
 * full width, as siblings of the turn grid — a permission ask is the transcript
 * stopping, not a paragraph of a reply.
 */
export interface TranscriptCard {
  kind: 'card';
  block: Exclude<ConversationBlock, TurnBlock>;
}

export type TranscriptItem = TranscriptTurn | TranscriptCard;

function isTurnBlock(b: ConversationBlock): b is TurnBlock {
  // thinking-blocks: a thought is part of the reply it precedes, never a card.
  return b.kind === 'user' || b.kind === 'assistant' || b.kind === 'thinking' || b.kind === 'tool' || b.kind === 'subagent';
}

/**
 * Fold a block list into turns.
 *
 *  - a `user` block always opens its OWN turn: two prompts in a row are two
 *    turns, because each carries its own clock and the reader sent them at
 *    different moments.
 *  - `assistant` / `tool` / `subagent` extend the open reply, or open one — a
 *    tool call that arrived before any prose (a reply that went straight to
 *    work) leads its own turn rather than floating loose.
 *  - a card closes whatever turn is open and stands alone. It has to: the card
 *    renders at transcript level, so it cannot sit inside the turn's content
 *    column, and anything after it is a genuinely separate stretch of work.
 *
 * transcript-perf FR-2: `previous` is the last render's own output. A turn
 * whose block list comes out elementwise-identical to the matching turn from
 * `previous` (same `turnId`, same blocks in the same order, by reference)
 * reuses THAT wrapper object rather than a fresh one — so `Turn`'s
 * `React.memo` bails on every turn except the one whose blocks actually
 * changed, instead of re-rendering the whole transcript on every streamed
 * token. Omit `previous` (as every direct test call below does) and every
 * turn is freshly built, exactly as before.
 */
export function groupTurns(blocks: ConversationBlock[], previous?: TranscriptItem[]): TranscriptItem[] {
  const prevTurnsById = new Map<string, TranscriptTurn>();
  if (previous !== undefined) {
    for (const item of previous) {
      if (item.kind === 'turn') prevTurnsById.set(item.turnId, item);
    }
  }

  const out: TranscriptItem[] = [];
  let openId: string | null = null;
  let openRole: TurnRole | null = null;
  let openBlocks: TurnBlock[] | null = null;

  const closeOpen = () => {
    if (openId === null || openRole === null || openBlocks === null) return;
    out.push(reuseOrBuild(openId, openRole, openBlocks, prevTurnsById));
    openId = null;
    openRole = null;
    openBlocks = null;
  };

  for (const b of blocks) {
    if (!isTurnBlock(b)) {
      closeOpen();
      out.push({ kind: 'card', block: b });
      continue;
    }
    const role: TurnRole = b.kind === 'user' ? 'user' : 'assistant';
    if (openBlocks !== null && openRole === role && role === 'assistant') {
      openBlocks.push(b);
      continue;
    }
    closeOpen();
    openId = b.blockId;
    openRole = role;
    openBlocks = [b];
  }
  closeOpen();
  return out;
}

function reuseOrBuild(
  turnId: string,
  role: TurnRole,
  blocks: TurnBlock[],
  prevTurnsById: Map<string, TranscriptTurn>,
): TranscriptTurn {
  const prev = prevTurnsById.get(turnId);
  if (prev !== undefined && prev.role === role && sameBlocks(prev.blocks, blocks)) return prev;
  return { kind: 'turn', turnId, role, blocks };
}

function sameBlocks(a: TurnBlock[], b: TurnBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ---------- header derivation (9a: `Francois · sonnet 4.7 · 3 steps · 1m 52s`) ----------

/** A "step" is work the reply did — a tool call or a dispatch, never prose. */
export function turnStepCount(turn: TranscriptTurn): number {
  return turn.blocks.filter((b) => b.kind === 'tool' || b.kind === 'subagent').length;
}

/**
 * When the turn began: the first block that carries a time. `at` is optional in
 * the contract (a transcript written before timestamps existed has none), so a
 * turn can legitimately have no start — and then it states no clock at all
 * rather than inventing one.
 */
export function turnStartedAt(turn: TranscriptTurn): number | null {
  for (const b of turn.blocks) {
    if (b.at !== undefined) return b.at;
  }
  return null;
}

/**
 * FRAN-60: the stamp of the prompt an assistant turn answers — the user turn
 * right before it — so a live reply (whose blocks carry no stamp yet) times
 * its work from when it was asked, and keeps that figure across a remount.
 * Undefined for a prompt, a reply with no prompt before it, or an unstamped one.
 */
export function promptStampFor(items: readonly TranscriptItem[], index: number): number | undefined {
  const item = items[index];
  const prev = items[index - 1];
  if (item?.kind !== 'turn' || item.role !== 'assistant' || prev?.kind !== 'turn' || prev.role !== 'user') return undefined;
  return turnStartedAt(prev) ?? undefined;
}

/** How recent a prompt's stamp must be for it to count as "just sent". */
export const FRESH_PROMPT_MS = 2000;

/**
 * True iff this is a prompt the user sent a moment ago — the only turn that
 * lands with the send animation. Judged against the block's own stamp rather
 * than "first mount", because a restored transcript and a turn remounted by
 * scrolling back both mount for the first time without being new.
 */
export function isFreshPrompt(turn: TranscriptTurn, now: number): boolean {
  if (turn.role !== 'user') return false;
  const at = turnStartedAt(turn);
  return at !== null && now - at < FRESH_PROMPT_MS;
}

/**
 * transcript-perf FR-4: true iff any block in the turn is still streaming.
 * The caller (ConversationView) uses this to decide whether a turn's `now`
 * prop should track the ticking clock or stay frozen — `turnSpanMs` below
 * only ever reads `now` for a streaming turn, so a settled turn's `now` is
 * otherwise dead weight that would defeat Turn's React.memo bail-out.
 */
export function turnIsStreaming(turn: TranscriptTurn): boolean {
  return turn.blocks.some((b) => b.isStreaming);
}

/** When the turn last did something: the last block that carries a time. */
export function turnEndedAt(turn: TranscriptTurn): number | null {
  for (let i = turn.blocks.length - 1; i >= 0; i--) {
    const at = turn.blocks[i]!.at;
    if (at !== undefined) return at;
  }
  return null;
}

/**
 * How long the turn ran. A turn still streaming runs to `now` (the caller ticks
 * it), a finished one to its last block. Clamped at 0 — a clock that stepped
 * backwards between two blocks must not read as a negative duration.
 */
export function turnSpanMs(turn: TranscriptTurn, now: number): number | null {
  const start = turnStartedAt(turn);
  if (start === null) return null;
  const end = turnIsStreaming(turn) ? now : (turnEndedAt(turn) ?? start);
  return Math.max(0, end - start);
}

/**
 * The right-hand side of the header row: `3 steps · 1m 52s`. Each half is
 * dropped when it cannot be claimed — a prompt has no steps, an untimed turn
 * has no duration, and a turn with neither states nothing.
 */
export function turnMeta(turn: TranscriptTurn, now: number): string {
  // A prompt is one block: its span is always zero, and `0s` beside a message
  // the reader just typed states nothing. The user turn's right-hand slot is
  // the clock (formatClock), which the header renders instead.
  if (turn.role === 'user') return '';
  const parts: string[] = [];
  const steps = turnStepCount(turn);
  if (steps > 0) parts.push(steps === 1 ? '1 step' : `${steps} steps`);
  const span = turnSpanMs(turn, now);
  if (span !== null) parts.push(formatTurnDuration(span));
  return parts.join(' · ');
}

/** 9a: the prompt is stamped with a zero-padded 24h local wall clock. */
export function formatClock(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * `1m 52s` — the largest two non-zero units, dropping a zero remainder so a
 * round two minutes reads `2m` rather than `2m 0s`. Sub-second rounds down to
 * `0s`: a reply that landed instantly took no measurable time, and `0.9s` is
 * more precision than the header is claiming.
 */
export function formatTurnDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  if (h > 0) return m === 0 ? `${h}h` : `${h}h ${m}m`;
  if (m > 0) return s === 0 ? `${m}m` : `${m}m ${s}s`;
  return `${s}s`;
}

// ---------- tool rows (9a: the result is chips, not a trailing sentence) ----------

/** 'reason': the text of a hook refusal — error-coloured, unfilled, truncating. */
export type ToolChipTone = 'add' | 'del' | 'error' | 'warn' | 'plain' | 'reason';

export interface ToolChip {
  tone: ToolChipTone;
  text: string;
  /** Hover text — the reason chip truncates, so its whole text rides here. */
  title?: string;
}

/** The core's edit/multi-edit meta — `+88 −140`, U+2212 minus (tools.rs). */
const LINE_CHANGE_META = /^\+(\d+)\s+[−-](\d+)$/;

/**
 * Turn a tool block's `meta` into the row's right-hand chips.
 *
 * Only the line-change meta fans out, into a green added chip and a red removed
 * one — that is the shape 9a draws, and the only meta whose two halves mean
 * different things. Everything else stays ONE chip: `7 matches · 3 files` is a
 * single sentence about a single result, and splitting it on the separator
 * would make the row look like two unrelated outcomes.
 */
export function toolResultChips(meta: string | undefined, resultTone?: ToolResultTone): ToolChip[] {
  if (meta === undefined || meta === '') return [];
  // hook-diagnostics: the core says outright when a result failed, and when a
  // PreToolUse hook refused it (meta = the reason's first line). Those win
  // over every wording rule below — a refusal reason rarely says "error".
  if (resultTone === 'hookRefusal') {
    return [
      { tone: 'error', text: 'refused by hook', title: 'Refused by a PreToolUse hook' },
      { tone: 'reason', text: meta, title: meta },
    ];
  }
  if (resultTone === 'error') return [{ tone: 'error', text: meta }];
  const change = LINE_CHANGE_META.exec(meta);
  if (change !== null) {
    return [
      { tone: 'add', text: `+${change[1]}` },
      // Normalized to the core's U+2212, so an ASCII minus never renders at a
      // different width from the added chip beside it.
      { tone: 'del', text: `−${change[2]}` },
    ];
  }
  // pi-transcript-events: a runtime tool call that never settled cleanly —
  // 'cancelled' (the user/session stopped it) or 'unknown' (the runtime never
  // reported a terminal state) — reads as neither a failure nor an ordinary
  // result: 'error' would overstate it, 'plain' would hide it next to a
  // genuine success. Matched WHOLE, unlike the error rule above: these are the
  // two words `runtimeToolStatusLabel` writes and nothing else, while a Claude
  // meta is free-form (tools.rs gives a Task row the first line of the
  // subagent's own result) and must not turn amber for mentioning one.
  let tone: ToolChipTone = 'plain';
  if (/\b(error|failed|failure)\b/i.test(meta)) tone = 'error';
  else if (meta === 'cancelled' || meta === 'unknown') tone = 'warn';
  return [{ tone, text: meta }];
}
