// FRAN-50 (TC-9) — a streaming reply fades in chunk by chunk (Figma 361:36718,
// "Stream · 120ms per chunk": an opacity fade, no caret, no typewriter) without
// re-rendering the whole markdown body on every flush (transcript-perf).
//
// Two pure halves, both consumed by MarkdownView's `StreamingMarkdown`:
//   · `streamSplitIndex` cuts the source at the last top-level block boundary.
//     Everything before it is SETTLED — parsed and rendered once per new
//     paragraph, memoised on its text — and only the TAIL after it re-parses on
//     each flush. Prose cannot change above a blank line once the model has
//     written below it, so the split never alters what the settled half says.
//   · `advanceStreamCuts` / `streamSegments` remember, per rendered text leaf,
//     where each flush ended, so the newest stretch of text can mount as its own
//     keyed <span> and play a CSS fade exactly once. Only the last few chunks
//     stay spans; older ones fold back into plain text.

/** How many recent chunks of one text leaf stay separate spans. A flush lands
 *  per animation frame, so 8 chunks outlive a 120ms fade with room to spare. */
export const STREAM_LIVE_CHUNKS = 8;

/**
 * The offset where the streaming tail begins: the start of the last top-level
 * block that follows a blank line, outside any fenced code block. 0 when the
 * whole text is one block (it is all tail). A line indented after a blank is a
 * continuation (a list item's second paragraph, indented code) and never
 * starts a new top-level block, so it never splits.
 */
export function streamSplitIndex(text: string): number {
  let boundary = 0;
  let pos = 0;
  let prevBlank = false;
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const start = pos;
    pos += line.length + 1;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      // Inside a fence nothing splits; only a closing run of the same char ends it.
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      prevBlank = false;
      continue;
    }
    const blank = line.trim() === '';
    if (!blank && prevBlank && !/^\s/.test(line)) boundary = start;
    if (marker !== undefined) fence = marker;
    prevBlank = blank;
  }
  return boundary;
}

/** One text leaf's stream memory: its last rendered value and where the
 *  recent flushes ended (ascending offsets into `value`). */
export interface StreamCuts {
  value: string;
  starts: number[];
}

/** A leaf seen for the first time: nothing fades (a mount mid-stream — a
 *  session switch, a held pane shown — must not replay the text it restores). */
export function initialStreamCuts(value: string): StreamCuts {
  return { value, starts: [] };
}

/**
 * The cuts after the leaf renders `value`. An extension of the previous value
 * records a new chunk starting where that value ended; the same value changes
 * nothing (a StrictMode double render is idempotent); anything else — the
 * parser re-reading the tail (an emphasis closing, a list starting) — resets,
 * so the leaf shows plainly rather than fading text that did not just arrive.
 */
export function advanceStreamCuts(prev: StreamCuts, value: string, keep = STREAM_LIVE_CHUNKS): StreamCuts {
  if (value === prev.value) return prev;
  if (prev.value.length > 0 && value.startsWith(prev.value)) {
    return { value, starts: [...prev.starts, prev.value.length].slice(-keep) };
  }
  return initialStreamCuts(value);
}

export interface StreamSegments {
  /** Settled text, rendered as a plain text node. */
  head: string;
  /** Recent chunks, each keyed by its start offset so it mounts (and fades) once. */
  chunks: { start: number; text: string }[];
}

export function streamSegments(cuts: StreamCuts): StreamSegments {
  const { value, starts } = cuts;
  const chunks = starts.map((start, i) => ({ start, text: value.slice(start, starts[i + 1] ?? value.length) }));
  return { head: value.slice(0, starts[0] ?? value.length), chunks: chunks.filter((c) => c.text !== '') };
}
