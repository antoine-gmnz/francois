// Hydration + live SessionEvent subscription for the SESSION tab
// (conversation-view FR-8/9/10). Extracted from ConversationView so the
// component body is JSX + a thin composer; this hook owns the transcript
// reducer, the hydration/pin state that follows it, and the slash-menu
// registry hydration that piggybacks on the same session.commands events.
//
// One mount is no longer one VIEWING: the main pane's `SessionViewHost` keeps
// the last few sessions' transcripts mounted and hidden, so this hook now runs
// for a session nobody is looking at. It stays subscribed there — that is what
// makes coming back instant, and what keeps a background session's transcript
// current — but everything whose only value is on screen is gated on `visible`
// (the rAF delta coalescer below, and the scroll pin, which cannot write a
// meaningful scrollTop against a `display: none` subtree).

import { useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react';
import type { TranscriptPage } from '../../../contract/conversation-view';
import type { SessionEvent, SessionStatus, SlashCommandInfo } from '../../../contract/common';
import { getTranscript, sessionListCommands } from '../../lib/api';
import { useDelayedFlag } from '../../lib/hooks/useDelayedFlag';
import { useHydratedSubscription } from '../../lib/hooks/useHydratedSubscription';
import { subscribeSessionEvents } from '../../lib/session-events';
import { useStore } from '../../lib/store';
import { getSessionCommands, setSessionCommands } from '../commands/slash-menu';
import {
  applySessionEvent,
  decideEarlierActivation,
  deltaFromEvent,
  deriveShowSkeleton,
  drainDeltas,
  earlierRowState,
  isKnownEmptySession,
  isTranscriptRelevantEvent,
  pushDelta,
  RENDER_WINDOW,
  shouldScheduleDeltaFlush,
  transcriptReducer,
  type ConversationEventSetters,
  type DeltaChunk,
  type EarlierRowState,
  type TranscriptAction,
  type TranscriptState,
} from './conversation-blocks';
import { countBlocksAfter, FOLLOW_SMOOTH_MS, followDecision, pinAfterReflow, type ScrollSample } from './follow-tail';

/** session-switch-loader FR-2: the skeleton/hairline never fire for a load
 *  short enough to be imperceptible. */
const SKELETON_DELAY_MS = 140;

export interface ConversationTranscript {
  state: TranscriptState;
  dispatch: (action: TranscriptAction) => void;
  hydrated: boolean;
  hydrationError: string | null;
  status: SessionStatus;
  errorMessage: string | undefined;
  resumeFailed: boolean;
  dismissResumeFailed: () => void;
  /** The raw `USAGE_LIMIT` message behind the plan-limit banner, or null. */
  limitNotice: string | null;
  dismissLimitNotice: () => void;
  commands: SlashCommandInfo[];
  setCommands: (commands: SlashCommandInfo[]) => void;
  isPinned: boolean;
  setPinned: (value: boolean) => void;
  scrollRef: RefObject<HTMLDivElement>;
  onScroll: () => void;
  /** FRAN-61: re-judge the pin after a reflow with no scroll (a digest opened or folded back). */
  recheckPin: () => void;
  jumpToLatest: () => void;
  /** FRAN-50: blocks landed since the user scrolled away; 0 while pinned. */
  newSinceUnpin: number;
  /** transcript-scale FR-12: the earlier-blocks row's visibility + count. */
  earlierRow: EarlierRowState;
  /** transcript-scale FR-13: activate the earlier-blocks row. */
  activateEarlier: () => void;
  /**
   * session-switch-loader FR-1..FR-3: whether ConversationView's loading
   * branch (skeleton + hairline) should render — past the 140ms gate, still
   * unhydrated, no hydration error, and this session is not known-empty.
   */
  showSkeleton: boolean;
}

/**
 * @param visible whether this transcript is the one on screen. A held-but-hidden
 * mount buffers its deltas instead of scheduling frames, and re-pins on the flip
 * back to visible. Defaults to true — a call site that mounts one transcript at
 * a time never has to think about it.
 */
export function useConversationTranscript(sessionId: string, visible = true): ConversationTranscript {
  const [state, dispatch] = useReducer(transcriptReducer, { blocks: [], windowSize: RENDER_WINDOW });
  const [hydrated, setHydrated] = useState(false);
  // transcript-scale FR-6/FR-7: whether older blocks exist beyond what the
  // reducer holds — hook state beside `hydrated` (spec §6), updated by every
  // page (initial hydration and each "earlier" fetch).
  const [hasMore, setHasMore] = useState(false);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  // Read once at mount (matches the original `useState(meta?.status ?? 'idle')`
  // initializer, which also only ever applied meta's value once).
  const [status, setStatus] = useState<SessionStatus>(
    () => useStore.getState().sessions.find((session) => session.id === sessionId)?.status ?? 'idle',
  );
  const [errorMessage, setErrorMessage] = useState<string | undefined>(
    () => useStore.getState().sessions.find((session) => session.id === sessionId)?.errorMessage,
  );
  const [isPinned, setPinned] = useState(true);
  const [resumeFailed, setResumeFailed] = useState(false); // durable-sessions FR-14 banner
  // The plan-limit banner. Session-scoped like the one above, and cleared by the
  // next user turn — the limit either lifted, in which case the turn runs, or it
  // did not and a fresh notice replaces this one. That turn is now the ONLY
  // thing that clears it: the view is keyed by session but held across a switch
  // (SessionViewHost), so looking at another session and coming back no longer
  // dismisses it by remounting — which is the honest behaviour, since the limit
  // did not lift because you looked away.
  const [limitNotice, setLimitNotice] = useState<string | null>(null);

  // slash-menu popup state (spec §6): registry mirror for THIS session
  // (cache-seeded, FR-10). Component-local and session-scoped — this mount is
  // keyed by sessionId, so it can never show another session's registry; it is
  // seeded from the cache, refreshed by the listCommands effect below, and kept
  // live by `session.commands` for as long as the host holds it.
  const [commands, setCommands] = useState<SlashCommandInfo[]>(() => getSessionCommands(sessionId));

  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  pinnedRef.current = isPinned;
  // FRAN-50: the last block on screen when the user scrolled away — the "↓ N
  // new" pill counts what landed after it (an id, so prepends never skew it).
  const [unpinAnchor, setUnpinAnchor] = useState<string | null>(null);
  // The previous scroll sample, so onScroll can tell the user moving UP from a
  // smooth follow still travelling down (./follow-tail).
  const lastScrollRef = useRef<ScrollSample>({ top: 0, height: 0 });
  // A smooth follow only once this mount has painted its hydrated transcript —
  // the seed itself, and every jump before it, land instantly.
  const followSmoothRef = useRef(false);
  // One smooth follow in flight at a time (FOLLOW_SMOOTH_MS): re-issuing a
  // smooth scroll on every flush restarts its easing from rest each frame, and
  // the view would trail a fast stream. Flushes inside the window only mark a
  // follow pending; one trailing follow goes out when it closes. A timer, not
  // an animation loop — the scrolling itself is the browser's.
  const followTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followPendingRef = useRef(false);
  useEffect(
    () => () => {
      if (followTimerRef.current !== null) clearTimeout(followTimerRef.current);
    },
    [],
  );
  const followTail = (el: HTMLDivElement, smooth: boolean, force = false): void => {
    if (!smooth || prefersReducedMotion() || typeof el.scrollTo !== 'function') {
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (followTimerRef.current !== null) {
      if (!force) {
        followPendingRef.current = true;
        return;
      }
      clearTimeout(followTimerRef.current);
    }
    followPendingRef.current = false;
    el.scrollTo({ top: el.scrollHeight - el.clientHeight, behavior: 'smooth' });
    followTimerRef.current = setTimeout(() => {
      followTimerRef.current = null;
      const pending = followPendingRef.current;
      followPendingRef.current = false;
      if (pending && pinnedRef.current && scrollRef.current) followTail(scrollRef.current, true);
    }, FOLLOW_SMOOTH_MS);
  };
  // Read through a ref by the pin effect below, which must re-run on the
  // transcript changing only — never because this closure was rebuilt.
  const followTailRef = useRef(followTail);
  followTailRef.current = followTail;

  const eventSetters: ConversationEventSetters = {
    setStatus,
    setErrorMessage,
    setResumeFailed,
    setLimitNotice,
    setPinned,
    setCommands,
    patchUsage: (usedTokens, limitTokens) => useStore.getState().patchUsage(sessionId, usedTokens, limitTokens),
    setHasMore,
  };

  // transcript-scale FR-13: gates "two rapid activations" (edge case §7) and
  // the mounted guard for a page that resolves after a session switch (§7 —
  // "discarded by the existing mounted guard"). Both refs, not state: neither
  // should itself trigger a render.
  const fetchingRef = useRef(false);
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, [sessionId]);
  // FR-14: the scrollHeight captured just before a prepend/expand mutates
  // `state.blocks`, so the layout effect below can correct scrollTop by the
  // exact delta instead of re-pinning or jumping.
  const pendingScrollHeightRef = useRef<number | null>(null);

  const activateEarlier = () => {
    const decision = decideEarlierActivation(state, hasMore, fetchingRef.current);
    if (decision.kind === 'expand') {
      if (scrollRef.current) pendingScrollHeightRef.current = scrollRef.current.scrollHeight;
      dispatch({ t: 'expandWindow' });
    } else if (decision.kind === 'fetch') {
      fetchingRef.current = true;
      void getTranscript(sessionId, { before: decision.before }).then((res) => {
        fetchingRef.current = false;
        if (!liveRef.current || !res.ok) return;
        if (scrollRef.current) pendingScrollHeightRef.current = scrollRef.current.scrollHeight;
        dispatch({ t: 'prepend', blocks: res.data.blocks });
        setHasMore(res.data.hasMore);
      });
    }
  };

  // transcript-perf FR-5..9: the rAF delta coalescer. Ref-held (never state,
  // spec §6) so buffering itself never triggers a render; a burst of
  // `assistant.delta` events inside one animation frame merges into ONE
  // `deltaBatch` dispatch per blockId (arrival order preserved — see
  // pushDelta/drainDeltas), so the existing scroll-pin effect below (keyed on
  // `state.blocks`) writes `scrollTop` at most once per flush too (FR-8).
  const deltaBufferRef = useRef<Map<string, DeltaChunk[]>>(new Map());
  const rafRef = useRef<number | null>(null);
  // `onTranscriptEvent` is captured ONCE per subscription (the [sessionId]-keyed
  // effect below), so reading `visible` from the closure would freeze this hook
  // on its mount-time visibility forever. A ref is the only value the captured
  // handler can read that stays current — mirrored during render, like
  // `pinnedRef` above, so no event can ever read a stale visibility.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const flushDeltas = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    for (const action of drainDeltas(deltaBufferRef.current)) dispatch(action);
  };

  // Shared by both delta sources below (plain Claude `assistant.delta` and
  // Pi's nested `runtime.event` kind 'assistant.delta', pi-transcript-events
  // FR-8: "retain frame batching") — same buffer, same rAF schedule, so a
  // burst from either still coalesces into one deltaBatch dispatch per frame.
  const bufferDelta = (blockId: string, text: string, offset: number) => {
    pushDelta(deltaBufferRef.current, blockId, text, offset);
    // A HIDDEN transcript buffers and does nothing else: a frame scheduled
    // for a `display: none` subtree spends the visible session's frame budget
    // rendering markdown nobody can see. The buffer is drained the moment
    // this session comes back (the effect below), by the next non-delta event
    // (FR-6), and on unmount (FR-7) — so nothing is ever lost, only deferred.
    if (shouldScheduleDeltaFlush(visibleRef.current, rafRef.current !== null)) {
      rafRef.current = requestAnimationFrame(flushDeltas);
    }
  };

  const onTranscriptEvent = (e: SessionEvent) => {
    const delta = deltaFromEvent(e);
    if (delta) {
      bufferDelta(delta.blockId, delta.text, delta.offset);
      return;
    }
    // FR-6: any non-delta event flushes the pending buffer BEFORE it applies,
    // so a delta can never be reordered behind a tool.start/assistant.done/card.
    flushDeltas();
    applySessionEvent(dispatch, eventSetters, e);
  };

  // FR-7: a pending delta is never dropped on unmount or session switch —
  // both tear down this same [sessionId]-keyed effect.
  useEffect(() => () => flushDeltas(), [sessionId]);

  // The flip to visible settles both things a hidden mount left pending: the
  // buffered deltas (above) and the scroll pin. The pin's layout effect below
  // DID run while hidden, but `scrollHeight` is 0 on a `display: none` subtree,
  // so it wrote a meaningless scrollTop — the transcript would come back
  // scrolled to the top of a conversation the user left pinned to its tail.
  useEffect(() => {
    if (!visible) return;
    flushDeltas();
    if (pinnedRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    // `[visible]` alone, deliberately: `flushDeltas` and the two refs above are
    // rebuilt or read every render, and re-running this on anything but the
    // FLIP would re-pin a transcript the user has scrolled away from.
  }, [visible]);

  // Hydration + live events (FR-8/9/10). Component is keyed by sessionId in the
  // parent, so this runs fresh per session; a stale getTranscript after unmount
  // is discarded via useHydratedSubscription's own mounted guard (FR-9). It now
  // runs ONCE per held mount rather than once per visit — which is the point of
  // the host: switching away and back costs no `getTranscript` at all.
  useHydratedSubscription<SessionEvent, TranscriptPage>({
    enabled: true,
    // transcript-scale FR-21: through the one router subscription, scoped to
    // this session — the router already guarantees relevance, so isRelevant
    // below is trivially true.
    subscribe: (cb) =>
      subscribeSessionEvents(sessionId, (e) => {
        // slash-menu edge 7: cache the registry for EVERY session (no UI effect
        // for non-visible ones — they re-seed from this cache when shown).
        if (e.type === 'session.commands') setSessionCommands(e.sessionId, e.commands);
        cb(e);
      }),
    fetchInitial: () => getTranscript(sessionId),
    // transcript-scale FR-21 regression fix: agent.update/workflow.update carry
    // no sessionId, so the router (session-events.ts) broadcasts them to every
    // session — filter them out here rather than let them reach
    // onTranscriptEvent, which would force-flush this session's rAF-coalesced
    // deltas for another session's subagent/workflow update.
    isRelevant: isTranscriptRelevantEvent,
    onHydrated: (page) => {
      dispatch({ t: 'seed', blocks: page.blocks });
      setHydrated(true);
      setPinned(true);
      setHasMore(page.hasMore); // transcript-scale FR-6
    },
    onEvent: onTranscriptEvent,
    onError: (message) => setHydrationError(message),
    deps: [sessionId],
  });

  // slash-menu FR-10: seed the registry on mount / session switch (the keyed
  // remount makes both the same path). The cache gave an instant value above;
  // listCommands refreshes it. Errors keep whatever the cache had.
  useEffect(() => {
    let mounted = true;
    void sessionListCommands(sessionId).then((res) => {
      if (!mounted || !res.ok) return;
      setSessionCommands(sessionId, res.data);
      setCommands(res.data);
    });
    return () => {
      mounted = false;
    };
  }, [sessionId]);

  // FR-14: preserve the reading position across an "earlier" expansion — the
  // element at the top of the viewport stays there. Takes priority over the
  // pin-to-bottom effect below (an expansion never sets isPinned and never
  // scrolls to the bottom — decideEarlierActivation/activateEarlier never fire
  // while the user is pinned to a live tail, so the two never race in practice).
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = pendingScrollHeightRef.current;
    if (before !== null && el) {
      pendingScrollHeightRef.current = null;
      el.scrollTop += el.scrollHeight - before;
      return;
    }
    if (pinnedRef.current && el) {
      // FRAN-50 (TC-9): a live append is FOLLOWED — a smooth scroll to the
      // newest block — once this transcript is on screen and hydrated. The
      // hydration seed and a hidden mount still jump.
      followTailRef.current(el, followSmoothRef.current && visibleRef.current);
    }
    followSmoothRef.current = hydrated;
  }, [state.blocks, state.windowSize, hydrated]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const now = { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight };
    const decision = followDecision(lastScrollRef.current, now, pinnedRef.current);
    lastScrollRef.current = { top: now.top, height: now.height };
    if (decision === 'unpin') {
      // FR-19, FRAN-50: the moment the user scrolls up, following stops — the
      // ref flips synchronously so the very next flush cannot scroll again.
      pinnedRef.current = false;
      setUnpinAnchor(state.blocks[state.blocks.length - 1]?.blockId ?? null);
      setPinned(false);
    } else if (decision === 'repin') {
      // A manual return to the bottom re-pins and clears the pill, not only
      // the pill's own click.
      pinnedRef.current = true;
      setPinned(true);
    }
  };

  const recheckPin = () => {
    const el = scrollRef.current;
    if (!el) return;
    const now = { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight };
    const decision = pinAfterReflow(now, pinnedRef.current);
    lastScrollRef.current = { top: now.top, height: now.height };
    if (decision === 'unpin') {
      pinnedRef.current = false;
      setUnpinAnchor(state.blocks[state.blocks.length - 1]?.blockId ?? null);
      setPinned(false);
    } else if (decision === 'repin') {
      pinnedRef.current = true;
      setPinned(true);
    }
  };

  const jumpToLatest = () => {
    pinnedRef.current = true;
    setPinned(true);
    if (scrollRef.current) followTail(scrollRef.current, true, true);
  };

  // session-switch-loader FR-2: "hydration in flight for this sessionId" —
  // true from mount (this hook runs fresh per session, see the top-of-file
  // note) until `hydrated` flips or `hydrationError` is set, both of which
  // flip this false and so cancel/reset the delay gate below.
  const hydrating = !hydrated && hydrationError === null;
  const delayedHydrating = useDelayedFlag(hydrating, SKELETON_DELAY_MS);
  // FR-3: read only the one field the known-empty check needs — the full
  // SessionMeta object (useSessionMeta) would re-render this hook's owner on
  // every roster field, not just this one.
  const contextUsedTokens = useStore((s) => s.sessions.find((session) => session.id === sessionId)?.contextUsedTokens);
  const showSkeleton = deriveShowSkeleton(delayedHydrating, hydrated, hydrationError, isKnownEmptySession(contextUsedTokens));

  return {
    state,
    dispatch,
    hydrated,
    hydrationError,
    status,
    errorMessage,
    resumeFailed,
    dismissResumeFailed: () => setResumeFailed(false),
    limitNotice,
    dismissLimitNotice: () => setLimitNotice(null),
    commands,
    setCommands,
    isPinned,
    setPinned,
    scrollRef,
    onScroll,
    recheckPin,
    jumpToLatest,
    newSinceUnpin: isPinned ? 0 : countBlocksAfter(state.blocks, unpinAnchor),
    earlierRow: earlierRowState(state, hasMore),
    activateEarlier,
    showSkeleton,
  };
}

/** FRAN-50 (TC-9): the follow is instant under prefers-reduced-motion. The
 *  smooth follow itself (followTail, in the hook) is the browser's own scroll
 *  animation, so its length is the engine's — close to the spec's 320ms. */
function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
