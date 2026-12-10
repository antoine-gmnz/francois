// FRAN-50 (TC-9) — following the tail of a streaming transcript (Figma
// 361:36718, "Follow tail · 320ms scroll · 160ms pill"). Pure; the hook
// (useConversationTranscript) owns the refs and the DOM writes.
//
// Following is a smooth scroll now, and a smooth scroll is itself a stream of
// `scroll` events still short of the bottom — so "far from the bottom" can no
// longer mean "the user left". What does: the view moved UP while the content
// did not shrink AND it is now off the bottom. A shrinking content height (a
// row collapsing) drags scrollTop down with it, and a taller viewport (a banner
// dismissed, the window resized) clamps scrollTop down while staying AT the
// bottom — neither is the user, so neither unpins.

/** Within this many px of the bottom counts as "at the latest" (FR-19). */
export const PIN_BAND_PX = 32;

/** One smooth follow's window (Figma "Follow tail · 320ms scroll"). While one
 *  is in flight further flushes do not restart it; one trailing follow is
 *  issued when it closes, so a fast stream is chased in steady glides. */
export const FOLLOW_SMOOTH_MS = 320;

export interface ScrollSample {
  top: number;
  height: number;
}

export type FollowDecision = 'unpin' | 'repin' | null;

export function followDecision(
  prev: ScrollSample,
  now: ScrollSample & { client: number },
  pinned: boolean,
): FollowDecision {
  const dist = now.height - now.top - now.client;
  if (pinned) return now.top < prev.top - 1 && now.height >= prev.height && dist > 1 ? 'unpin' : null;
  return dist <= PIN_BAND_PX ? 'repin' : null;
}

/**
 * FRAN-61: the pin after a reflow the USER caused without scrolling — a folded
 * turn reopened or folded back. No scroll event says where the view ended up,
 * so it is judged by position alone: off the bottom stops following (the next
 * streamed block must not pull the reopened turn away), back at it follows.
 */
export function pinAfterReflow(now: ScrollSample & { client: number }, pinned: boolean): FollowDecision {
  const dist = now.height - now.top - now.client;
  if (pinned) return dist > PIN_BAND_PX ? 'unpin' : null;
  return dist <= PIN_BAND_PX ? 'repin' : null;
}

/**
 * How many blocks landed after `anchorId` — the last block on screen when the
 * user scrolled away. An id, never an index: an earlier page prepended or the
 * render window widening must not inflate the count. 0 when nothing is
 * anchored, or the anchor is no longer held (a reseed): never a guess.
 */
export function countBlocksAfter(blocks: readonly { blockId: string }[], anchorId: string | null): number {
  if (anchorId === null) return 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]!.blockId === anchorId) return blocks.length - 1 - i;
  }
  return 0;
}

/** The pill's words: how much is waiting below, or just the way back. */
export function jumpPillLabel(count: number): string {
  return count > 0 ? `↓ ${count} new` : '↓ latest';
}
