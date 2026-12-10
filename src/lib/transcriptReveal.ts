// FRAN-62 (Figma T2 · Folding rules 391:41346 "Search & links"): a request to
// bring one block of a session's transcript into view, unfolding whatever
// Focus folded around it. Raised from outside the transcript — the Activity
// panel's "jump to step", a Ctrl/Cmd-click in the Changes tree — and answered
// by that session's ConversationView, which owns the folds.
//
// A tiny bus rather than store state: a reveal is an event, not a value. A
// request made while no view of the session is mounted (the pane was on DIFF)
// is held, latest wins, and handed to the first view that subscribes — within
// a few seconds: a jump nobody saw land must not fire minutes later.

/** What to reveal. Resolved to a block id against the rendered transcript (features/conversation/transcript-reveal). */
export type RevealTarget =
  | { kind: 'block'; blockId: string }
  /** The latest step that touched this file (an edit wins over a read). */
  | { kind: 'path'; path: string }
  /** The dispatch of a subagent (its type — the block's summary) or a Workflow run (its name), nearest in time to `at`. */
  | { kind: 'dispatch'; workflow: boolean; match: string; at: number };

type Listener = (target: RevealTarget) => void;

const listeners = new Map<string, Set<Listener>>();
const pending = new Map<string, { target: RevealTarget; at: number }>();

/** How long a held request stays deliverable — long enough for a tab switch to mount the view. */
export const REVEAL_HOLD_MS = 5_000;

export function requestReveal(sessionId: string, target: RevealTarget, now: number = Date.now()): void {
  const set = listeners.get(sessionId);
  if (set === undefined || set.size === 0) {
    pending.set(sessionId, { target, at: now });
    return;
  }
  for (const l of set) l(target);
}

/** Subscribe a session's view; a held request is delivered at once. Returns the unsubscribe. */
export function onRevealRequest(sessionId: string, listener: Listener, now: number = Date.now()): () => void {
  let set = listeners.get(sessionId);
  if (set === undefined) {
    set = new Set();
    listeners.set(sessionId, set);
  }
  set.add(listener);
  const held = pending.get(sessionId);
  if (held !== undefined) {
    pending.delete(sessionId);
    if (now - held.at <= REVEAL_HOLD_MS) listener(held.target);
  }
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(sessionId);
  };
}
