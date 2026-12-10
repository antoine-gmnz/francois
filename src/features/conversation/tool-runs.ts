// Render-time compaction of duplicate consecutive tool rows — split out of
// conversation-blocks.ts (file-size cap). Pure; no reducer state is touched.

import type { ConversationBlock, ToolConversationBlock } from '../../../contract/conversation-view';

// ---------- render-time compaction of duplicate tool rows ----------

/** The core's tool_meta line-change shape: `+N −M` (U+2212 minus). */
const LINE_CHANGE_META = /^\+(\d+) −(\d+)$/;

/**
 * Collapse runs of consecutive tool blocks that are identical except for their
 * meta (e.g. repeated `Edit  src/a.ts` rows) into one row. Line-change metas
 * (`+N −M`) sum across the run; other metas keep the newest value. Render-time
 * only — reducer state stays one block per event so blockId-keyed upserts
 * (toolDone replay, out-of-order arrivals) are untouched.
 *
 * The newest block represents the run: its blockId keys the row and its
 * streaming state wins (a still-streaming edit shows the run total so far).
 * A call that did not settle cleanly never merges — see `breaksToolRun` — so a
 * failure is never absorbed into a neighbouring success. Two Pi rows are
 * additionally held apart by their execution id: each `tool.update` is its own
 * call, and folding two of them would hide one from the transcript entirely.
 */
export function compactBlocks(blocks: ConversationBlock[]): ConversationBlock[] {
  const out: ConversationBlock[] = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (
      b.kind === 'tool' &&
      prev !== undefined &&
      prev.kind === 'tool' &&
      prev.tool === b.tool &&
      prev.summary === b.summary &&
      prev.execution?.id === b.execution?.id &&
      !breaksToolRun(prev) &&
      !breaksToolRun(b)
    ) {
      const merged = mergeToolRun(prev, b);
      RUN_LENGTH.set(merged, toolRunLength(prev) + 1);
      out[out.length - 1] = merged;
      continue;
    }
    out.push(b);
  }
  return out;
}

/**
 * FRAN-60: how many calls a compacted row stands for. Render-time side table,
 * keyed by the merged object compactBlocks just built — the contract's block
 * shape is never widened, and an uncompacted block simply reads 1. Without it
 * Focus's work line would say "ran 1 command" for three identical `npm test`s.
 */
const RUN_LENGTH = new WeakMap<ToolConversationBlock, number>();

export function toolRunLength(b: ToolConversationBlock): number {
  return RUN_LENGTH.get(b) ?? 1;
}

/**
 * FRAN-60: a step that FAILED — never folded, never merged. A Pi block answers
 * by its status; a Claude block by its explicit tone or, on older blocks, the
 * exact `error` meta. Codex and Grok carry no tone, so their own WHOLE metas
 * count too: `failed` (an MCP call, a patch, a Grok card) and `exit N` with
 * N ≠ 0 (a Codex command) — matched whole, never as words inside a free-form
 * meta. `cancelled` and `unknown` are not failures: they are amber, and fold.
 */
export function isFailedStep(b: ToolConversationBlock): boolean {
  if (b.execution !== undefined) return b.execution.status === 'failed';
  if (b.tone !== undefined) return true;
  return b.meta === 'error' || b.meta === 'failed' || (b.meta !== undefined && FAILED_EXIT_META.test(b.meta));
}

/** Codex's non-zero exit meta (`exit 1`, `exit -9`); a clean command never says `exit 0`. */
const FAILED_EXIT_META = /^exit -?(?!0$)\d+$/;

/**
 * Whether this row must stay visible on its own. The two runtimes are read
 * differently ON PURPOSE:
 *  - a Pi block carries the normalized lifecycle, so the STATUS answers —
 *    never the displayed word, which is presentation;
 *  - a plain Claude block has no status: an explicit `tone` (hook-diagnostics)
 *    or, on older blocks, the exact `error` meta marks a failure. Any other is
 *    free-form — a Task row's is the first line of the subagent's own result —
 *    so matching words inside it would break a run on prose.
 */
function breaksToolRun(b: ToolConversationBlock): boolean {
  // plan-view: each TodoWrite is a distinct snapshot of the plan — flipping a
  // step to in-progress keeps the same `N steps · M done` summary, and merging
  // would drop the newer checklist (and the latest-plan card with it). Same for a row's images (tool-images).
  if (b.plan !== undefined || (b.images?.length ?? 0) > 0) return true;
  if (isFailedStep(b)) return true;
  const status = b.execution?.status;
  return status === 'cancelled' || status === 'unknown';
}

function mergeToolRun(acc: ToolConversationBlock, b: ToolConversationBlock): ToolConversationBlock {
  const am = acc.meta !== undefined ? LINE_CHANGE_META.exec(acc.meta) : null;
  const bm = b.meta !== undefined ? LINE_CHANGE_META.exec(b.meta) : null;
  const meta =
    am && bm
      ? `+${Number(am[1]) + Number(bm[1])} −${Number(am[2]) + Number(bm[2])}`
      : (b.meta ?? acc.meta);
  return meta !== undefined ? { ...b, meta } : { ...b };
}

// ---------- FRAN-45 (TC-4): the step thread's words ----------

/** Tools whose in-flight step is a command being run rather than a file being touched. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/**
 * The verb a step row leads with. A settled step is named by its tool
 * (`Read`, `Edit`); a shell command still in flight says `Running`, which is
 * what the reader actually wants to know about it (Figma "Step / Running").
 */
export function stepVerb(tool: string, live: boolean): string {
  return live && SHELL_TOOLS.has(tool) ? 'Running' : tool;
}

/**
 * The clock a running step shows at its right edge: `0:12`, `12:04`,
 * `1:02:03`. Minutes unpadded — the figure sits in a column of `176 lines` and
 * `+11 −6`, where a leading zero is noise.
 */
export function formatStepElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (x: number) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${Math.floor(total / 60)}:${pad(s)}`;
}
