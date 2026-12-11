// FRAN-62 (TC-14, Figma T2 · Folding rules 391:41346): nothing Focus folds is
// out of reach. Pure helpers over the rendered transcript:
//
// - `findMatches`: the blocks a transcript search (⌘F) hits, in order;
// - `resolveRevealTarget`: a reveal request (a block, a file path, a
//   subagent/workflow dispatch) → the block it lands on;
// - `revealPlan`: what has to unfold to show that block — the turn digest
//   (FRAN-61) holding it, and the turn whose work line (FRAN-60) may;
// - `foldTally` / `densityHint`: the quiet "Focus · 9 steps and 2 turns
//   folded · v for Detailed" line at the transcript's foot.
//
// No DOM here; ConversationView performs the opening and the scroll.

import type { ConversationBlock, SubagentConversationBlock, ToolConversationBlock } from '../../../contract/conversation-view';
import type { RevealTarget } from '../../lib/transcriptReveal';
import type { TranscriptDensity } from '../../lib/densityStore';
import { foldTurn, type TranscriptEntry } from './transcript-fold';
import type { TranscriptItem } from './transcript-turns';

function itemBlocks(item: TranscriptItem): ConversationBlock[] {
  return item.kind === 'turn' ? item.blocks : [item.block];
}

/** Keys of a card's payload that are identity or styling, never something a reader would search for. */
const SKIP_KEYS = new Set(['kind', 'blockId', 'isStreaming', 'glyph', 'glyphColor', 'bodyColor', 'state', 'tone', 'id', 'at']);

function collectStrings(value: unknown, out: string[], depth: number): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!SKIP_KEYS.has(k)) collectStrings(v, out, depth + 1);
  }
}

/** What a search reads of one block: its prose, a step's tool + summary + figures + output, a card's own words. */
export function blockSearchText(b: ConversationBlock): string {
  switch (b.kind) {
    case 'user':
    case 'assistant':
    case 'thinking':
    case 'notice':
      return b.text;
    case 'tool':
      return [b.tool, b.summary, b.meta ?? '', b.execution?.outputText ?? ''].join('\n');
    case 'subagent':
      return [b.agentName, b.agentModel ?? '', b.meta ?? ''].join('\n');
    default: {
      const out: string[] = [];
      collectStrings(b, out, 0);
      return out.join('\n');
    }
  }
}

/** Block ids whose text contains the query (case-insensitive), in transcript order. A blank query finds nothing. */
export function findMatches(items: readonly TranscriptItem[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  const hits: string[] = [];
  for (const item of items) for (const b of itemBlocks(item)) if (blockSearchText(b).toLowerCase().includes(q)) hits.push(b.blockId);
  return hits;
}

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/** One side names the same file as the other: equal, or one is the other's tail at a `/`. */
function samePath(a: string, b: string): boolean {
  const x = normalizePath(a);
  const y = normalizePath(b);
  if (x === '' || y === '') return false;
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

/** The block a reveal request lands on; null when the rendered transcript holds nothing that fits. */
export function resolveRevealTarget(items: readonly TranscriptItem[], target: RevealTarget): string | null {
  const blocks = items.flatMap(itemBlocks);
  if (target.kind === 'block') return blocks.some((b) => b.blockId === target.blockId) ? target.blockId : null;
  if (target.kind === 'path') {
    let anyStep: string | null = null;
    let editStep: string | null = null;
    for (const b of blocks) {
      if (b.kind !== 'tool' || !samePath(b.summary, target.path)) continue;
      anyStep = b.blockId;
      if (EDIT_TOOLS.has(b.tool)) editStep = b.blockId;
    }
    return editStep ?? anyStep;
  }
  // A dispatch: the subagent block naming its type (the core summarises a
  // Task/Agent call by `subagent_type`), or the Workflow call naming its run —
  // several can share a name, so the nearest in time wins.
  const want = target.match.trim().toLowerCase();
  const candidates = blocks.filter((b): b is ToolConversationBlock | SubagentConversationBlock =>
    target.workflow ? b.kind === 'tool' && b.tool === 'Workflow' : b.kind === 'subagent',
  );
  const named = candidates.filter((b) => {
    if (want === '') return false;
    const text = b.kind === 'subagent' ? b.agentName : b.summary;
    return text.toLowerCase().includes(want);
  });
  // A Workflow call has no summary rule (the core falls back to its first
  // string field), so its name may be cut off: then any Workflow call, by time.
  const pool = named.length > 0 ? named : target.workflow ? candidates : [];
  let best: ToolConversationBlock | SubagentConversationBlock | null = null;
  let bestGap = Infinity;
  for (const b of pool) {
    const gap = b.at === undefined ? Number.MAX_SAFE_INTEGER : Math.abs(b.at - target.at);
    if (gap <= bestGap) {
      best = b;
      bestGap = gap;
    }
  }
  return best?.blockId ?? null;
}

export interface RevealPlan {
  blockId: string;
  /** The closed digest holding the block — reopen it; null when its exchange is already drawn. */
  promptId: string | null;
  /** The assistant turn holding the block — its work line opens if the block folded into it. */
  turnId: string | null;
}

/** What must unfold to show `blockId`; null when the block is not rendered (paged out, merged into a run). */
export function revealPlan(items: readonly TranscriptItem[], entries: readonly TranscriptEntry[], blockId: string): RevealPlan | null {
  const at = items.findIndex((it) => itemBlocks(it).some((b) => b.blockId === blockId));
  if (at === -1) return null;
  let promptId: string | null = null;
  for (let i = at; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'turn' && it.role === 'user') {
      const owner = it.turnId;
      if (entries.some((e) => e.kind === 'digest' && e.digest.promptId === owner && !e.open)) promptId = owner;
      break;
    }
  }
  const item = items[at]!;
  const turnId = item.kind === 'turn' && item.role === 'assistant' ? item.turnId : null;
  return { blockId, promptId, turnId };
}

export interface FoldTally {
  /** Steps folded into the work lines of the turns in view. */
  steps: number;
  /** Exchanges folded to a digest row. */
  turns: number;
}

/**
 * What Focus is holding back right now: the closed digests, plus the steps in
 * the work lines of every reply still drawn. `keep` is what the renderer draws
 * as something else (the latest plan card, a host's row) — never folded.
 */
export function foldTally(entries: readonly TranscriptEntry[], keep?: ReadonlySet<string>): FoldTally {
  let steps = 0;
  let turns = 0;
  for (const e of entries) {
    if (e.kind === 'digest') {
      if (!e.open) turns++;
      continue;
    }
    if (e.kind !== 'item' || e.item.kind !== 'turn' || e.item.role !== 'assistant') continue;
    steps += foldTurn(e.item.blocks, { live: false, now: 0, keep }).summary?.steps ?? 0;
  }
  return { steps, turns };
}

export interface DensityHint {
  mode: 'Focus' | 'Detailed';
  /** `9 steps and 2 turns folded`; null in Detailed. */
  folded: string | null;
  /** The density `v` switches to. */
  other: 'Focus' | 'Detailed';
}

/** The transcript's foot line (Figma 391:40768): what Focus folded and the way to the other density; null when Focus folded nothing. */
export function densityHintParts(density: TranscriptDensity, tally: FoldTally): DensityHint | null {
  if (density === 'detailed') return { mode: 'Detailed', folded: null, other: 'Focus' };
  const parts: string[] = [];
  if (tally.steps > 0) parts.push(`${tally.steps} ${tally.steps === 1 ? 'step' : 'steps'}`);
  if (tally.turns > 0) parts.push(`${tally.turns} ${tally.turns === 1 ? 'turn' : 'turns'}`);
  if (parts.length === 0) return null;
  return { mode: 'Focus', folded: `${parts.join(' and ')} folded`, other: 'Detailed' };
}

/** The foot line as one string — `Focus · 9 steps and 2 turns folded · v for Detailed` (the button's accessible name). */
export function densityHint(density: TranscriptDensity, tally: FoldTally): string | null {
  const h = densityHintParts(density, tally);
  if (h === null) return null;
  return [h.mode, h.folded, `v for ${h.other}`].filter((p) => p !== null).join(' · ');
}
