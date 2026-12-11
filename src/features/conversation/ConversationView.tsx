import { briefBlockId } from './brief-block';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConversationBlock } from '../../../contract/conversation-view';
import { isBusyStatus } from '../../../contract/fleet-board';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useSessionMeta } from '../../lib/hooks/useSessionMeta';
import { Stitch } from '../../ui/Loaders';
import { hasPendingPermissionBlock } from '../permissions/permission-card';
import { hasPendingQuestionBlock } from '../questions/question-card';
import { dismissWorktreeNotice, isWorktreeNoticeDismissed } from '../sessions/worktree';
import Block from './Block';
import ComposerPane from './ComposerPane';
import { TRANSCRIPT_TEXT_SELECT_STYLE, windowedBlocks } from './conversation-blocks';
import { compactBlocks } from './tool-runs';
import './conversation.css';
import EarlierBlocksRow from './EarlierBlocksRow';
import JumpToLatestChip from './JumpToLatestChip';
import ProjectHealthBanners from './ProjectHealthBanners';
import ResumeFailBanner from './ResumeFailBanner';
import { groupTurns, promptStampFor, turnIsStreaming, type TranscriptItem } from './transcript-turns';
import { latestPlanBlockId } from './plan-view';
import TranscriptSkeleton from './TranscriptSkeleton';
import Turn from './Turn';
import UsageLimitBanner from './UsageLimitBanner';
import { useConversationTranscript } from './useConversationTranscript';
import WelcomeBlock from './WelcomeBlock';
import WorktreeNotice from './WorktreeNotice';
import { TranscriptSession } from './transcript-session';
import { createArrivalLedger, recordArrivals } from './arrival';
import { Arrive } from './Arrive';
import { ArrivalLedgerContext } from './useArrive';
import { sessionIsRetired } from '../../lib/runtimeCapability';
import { useStore } from '../../lib/store';
import { assistantSpeaker, userTurnInitials } from './turn-speaker';
import { subagentRuns } from './subagent-line';
import { SubagentRunsContext } from './subagent-runs-context';
import { foldTranscript } from './transcript-fold';
import { EarlierTurnsLabel, TurnDigestRow } from './TurnDigest';

// transcript-perf: this component now owns ONLY the transcript's own state
// (the reducer, hydration, the worktree/resume/limit banners) plus the
// derived, memoized `items` it renders. Every bit of state that only ever fed
// the composer moved to ./ComposerPane (FR-1) — a keystroke re-renders that
// subtree alone. Block apply rules (reducer) and the SessionEvent dispatch
// table live in ./conversation-blocks — pure + unit-tested. Hydration/
// subscription plumbing lives in ./useConversationTranscript.

export interface ConversationViewProps {
  sessionId: string;
  /**
   * split-session FR-6: this pane is NOT focused — the composer is replaced by
   * an inert strip reading `click to focus this pane`, so a keystroke can never
   * land in the wrong session. The transcript keeps streaming, unchanged.
   */
  inert?: boolean;
  /** What the inert strip does when clicked: move focus to this pane. */
  onFocusRequest?: () => void;
  /**
   * split-by-4 FR-11: what an inert pane renders in the composer's place. The
   * grid chrome's footer is state-driven (`⌘2 to focus and type`, or *Review
   * diff* · *close pane ✕*), so the pane owns it rather than this view. Absent ⇒
   * the default `click to focus this pane` strip.
   */
  inertFooter?: ReactNode;
  /**
   * command-inspect FR-16: what a tool row's `shell ↗` does — switch THIS
   * pane's main tab to SHELL. Mirrors `SplitPane`'s own `onTab` prop, so a
   * split pane's inspect action can never reach across into another pane
   * (round-2 fix: it used to call the global `setFocusedPane('main')`, which
   * always targeted pane 0 regardless of which pane was actually open here).
   */
  onOpenShell: () => void;
  /**
   * Whether this transcript is the one ON SCREEN. False for a mount the main
   * pane's `SessionViewHost` is holding behind `display: none` — another
   * session's transcript, or this one while the pane shows DIFF/SHELL. It stays
   * subscribed either way (that is the point of holding it); what it gates is
   * the work that only pays off on a visible subtree — see
   * `useConversationTranscript`. Defaults to true for every call site that
   * mounts one view at a time (`SplitPane`).
   */
  visible?: boolean;
  /**
   * orchestrator §10.4 — generic host slots, all optional and absent for an
   * ordinary session (which then renders exactly as before):
   * - `toolRowOverride`: a node drawn IN PLACE OF one rendered tool row (the
   *   plan card replaces the Bash row whose output named its request);
   * - `aboveComposer`: a node pinned between the transcript and the composer;
   * - `composerPlaceholder`: the composer's idle placeholder (the
   *   done/error/question/approval placeholders still win);
   * - `onRenderedBlocks`: the blocks actually rendered (windowed + compacted),
   *   so a host can decide which row to anchor to.
   */
  toolRowOverride?: ToolRowOverride | null;
  aboveComposer?: ReactNode;
  composerPlaceholder?: string;
  onRenderedBlocks?: (blocks: readonly ConversationBlock[]) => void;
  /** FRAN-56: a role name the reply header shows in place of the vendor's (`Orchestrator`). */
  speakerName?: string;
  /**
   * jira-cohorte-bridge FR-9c — a line pinned above the transcript (a cohorte host's *cohorte
   * drives <KEY> in its own worktree*). Filled by the app shell, so this feature names no other.
   */
  pinned?: ReactNode;
}

export interface ToolRowOverride {
  blockId: string;
  node: ReactNode;
}

export default function ConversationView({
  sessionId,
  inert = false,
  onFocusRequest,
  inertFooter,
  onOpenShell,
  visible = true,
  toolRowOverride = null,
  aboveComposer,
  composerPlaceholder,
  onRenderedBlocks,
  speakerName,
  pinned,
}: ConversationViewProps) {
  const meta = useSessionMeta(sessionId);
  // FRAN-43: resolved once here so every Turn receives a string, never the Account.
  const accounts = useStore((s) => s.accounts);
  const userInitials = useMemo(() => userTurnInitials(accounts, meta?.accountId), [accounts, meta?.accountId]);
  // FRAN-44: memoised on its inputs so every Turn keeps the same object reference.
  const speaker = useMemo(
    () => assistantSpeaker(accounts, meta?.agentRuntime, meta?.accountId, speakerName),
    [accounts, meta?.agentRuntime, meta?.accountId, speakerName],
  );
  const {
    state,
    dispatch,
    hydrated,
    hydrationError,
    status,
    errorMessage,
    resumeFailed,
    dismissResumeFailed,
    limitNotice,
    dismissLimitNotice,
    commands,
    isPinned,
    setPinned,
    scrollRef,
    onScroll,
    recheckPin,
    jumpToLatest,
    newSinceUnpin,
    earlierRow,
    activateEarlier,
    showSkeleton,
  } = useConversationTranscript(sessionId, visible);

  // design 9a: a streaming turn's header counts its duration up. Gated on the
  // session being busy, so a transcript of finished turns re-renders never —
  // their spans are fixed by the blocks' own timestamps.
  const transcriptClock = useElapsedClock(isBusyStatus(status));

  // FRAN-42: which blocks just ARRIVED (and fade in) vs were only mounted —
  // the hydrated page, an earlier page, a block that landed while hidden
  // (./arrival). Folded in during render so a new block's components read
  // their arrival at mount; idempotent, so a StrictMode re-run is harmless.
  // One ledger per mount, and the mount is keyed by session — a remount
  // re-seeds from history, so switching sessions never replays the fade.
  const [arrivals] = useState(createArrivalLedger);
  useMemo(
    () => recordArrivals(arrivals, state.blocks, { hydrated, visible, now: Date.now() }),
    [arrivals, state.blocks, hydrated, visible],
  );

  // session-worktree FR-14: per-session dismissal, persisted in localStorage —
  // once dismissed the banner never returns for this session (component is
  // keyed by sessionId, so this state is naturally fresh per session).
  const [worktreeNoticeDismissed, setWorktreeNoticeDismissed] = useState(() => isWorktreeNoticeDismissed(sessionId));

  // transcript-perf FR-3: run ONLY when state.blocks itself changes — a
  // composer keystroke no longer even reaches this component (FR-1), so the
  // remaining trigger is an actual transcript event, matching what FR-3 asks.
  //
  // FR-2: `prevItemsRef` carries the last render's own `items` back into
  // `groupTurns`, which reuses a settled turn's wrapper object unchanged —
  // so a streamed token only ever produces a NEW `TranscriptTurn` reference
  // for the one turn actually receiving it, and every other `Turn`'s
  // `React.memo` bails on the rest.
  const prevItemsRef = useRef<TranscriptItem[]>([]);
  // transcript-scale FR-11: only the trailing RENDER_WINDOW blocks are ever
  // turned into DOM items — the rest stay held (bounded) but unmounted.
  const rendered = useMemo(() => compactBlocks(windowedBlocks(state)), [state]);
  const items = useMemo(() => {
    const next = groupTurns(rendered, prevItemsRef.current);
    prevItemsRef.current = next;
    return next;
  }, [rendered]);
  // FRAN-47: which subagent dispatches fold into one line (./SubagentLine).
  const subagentLines = useMemo(() => ({ sessionId, runs: subagentRuns(items) }), [sessionId, items]);
  useEffect(() => {
    onRenderedBlocks?.(rendered);
  }, [rendered, onRenderedBlocks]);
  const overrideId = toolRowOverride?.blockId ?? null;

  // FRAN-61 (TC-13): Focus folds each finished exchange into a one-line digest
  // once a later prompt exists. Derived from `items`, so a page paged in from
  // history arrives folded. `openedTurns` is the user's sticky choice, keyed by
  // the prompt's block id; this mount is keyed by session, so it never leaks.
  const [openedTurns, setOpenedTurns] = useState<ReadonlySet<string>>(NO_OPENED);
  const entries = useMemo(
    () => foldTranscript(items, { opened: openedTurns, hold: overrideId !== null ? new Set([overrideId]) : undefined }),
    [items, openedTurns, overrideId],
  );
  // The toggled row stays where the reader clicked it: its viewport offset is
  // taken before the toggle and restored after the commit, whatever grew or
  // shrank below it (and whatever the webview's own scroll anchoring did).
  const digestAnchorRef = useRef<{ id: string; top: number } | null>(null);
  const toggleTurn = useCallback(
    (promptId: string, row: HTMLElement) => {
      digestAnchorRef.current = { id: promptId, top: row.getBoundingClientRect().top };
      setOpenedTurns((prev) => {
        const next = new Set(prev);
        if (next.has(promptId)) next.delete(promptId);
        else next.add(promptId);
        return next;
      });
    },
    [],
  );
  useLayoutEffect(() => {
    const anchor = digestAnchorRef.current;
    const scroller = scrollRef.current;
    digestAnchorRef.current = null;
    if (anchor === null || scroller === null) return;
    const row = scroller.querySelector<HTMLElement>(`[data-digest-id="${CSS.escape(anchor.id)}"]`);
    if (row !== null) scroller.scrollTop += row.getBoundingClientRect().top - anchor.top;
    // No scroll event reports this reflow: a reopened turn that pushed the tail
    // off screen stops the follow, a fold back to the bottom resumes it.
    recheckPin();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recheckPin is rebuilt every render; only a toggle should run this
  }, [openedTurns, scrollRef]);

  // session-questions FR-20 / permission-guardrails FR-23: whether the
  // composer's placeholder should swap. Derived here (not passed as raw
  // `state.blocks`) so ComposerPane only re-renders when one of these
  // booleans actually flips, not on every streamed token.
  // plan-view: only the latest TodoWrite is drawn as a card (see ./plan-view).
  const planBlockId = useMemo(() => latestPlanBlockId(state.blocks), [state.blocks]);
  // jira-tickets FR-25c: a ticket session's first user block renders as its BRIEF.
  const ticketKey = meta?.ticket?.key;
  const hasMoreOnDisk = earlierRow.visible && earlierRow.count === null;
  const briefId = useMemo(
    () => briefBlockId(state.blocks, ticketKey !== undefined, hasMoreOnDisk),
    [state.blocks, ticketKey, hasMoreOnDisk],
  );
  const hasPendingQuestion = useMemo(() => hasPendingQuestionBlock(state.blocks), [state.blocks]);
  const hasPendingPermission = useMemo(() => hasPendingPermissionBlock(state.blocks), [state.blocks]);

  // pi-session-durability: present only on a Pi session (SessionMeta.recovery),
  // and only blocking for four of its six states — see isBlockingRecovery.
  const retired = sessionIsRetired(meta);

  return (
    <TranscriptSession.Provider value={sessionId}>
      <ArrivalLedgerContext.Provider value={arrivals}>
      <div className="conv-root" data-session-id={sessionId}>
        {/* session-worktree FR-14: pinned bare-checkout notice, above the transcript
            so it never scrolls away. attach-to-worktree FR-18: suppressed for an
            adopted tree — Francois made no claim about what is in it. */}
        {meta?.worktree && !meta.worktree.adopted && !worktreeNoticeDismissed && (
          <WorktreeNotice
            worktree={meta.worktree}
            onDismiss={() => {
              dismissWorktreeNotice(sessionId);
              setWorktreeNoticeDismissed(true);
            }}
          />
        )}

        {/* resume-fail banner (durable-sessions FR-14) — Claude only; unrelated
            to Pi's own recovery below (`recovery` is never set on a session this
            event fires for). */}
        {resumeFailed && <ResumeFailBanner onDismiss={dismissResumeFailed} />}

        {/* claude-project-health: untrusted folder ignoring its allow rules, and
            Cohorte's guard missing its interpreter. Probed on open/switch. */}
        <ProjectHealthBanners sessionId={sessionId} visible={visible} />

        {pinned}


        {/* pi-session-durability §8: missing/corrupt/incompatible/account-missing
            refuse resume with one cause plus Retry/Create new session (FR-3/7).
            `ready`/`disconnected` render nothing — resume then happens
            transparently on the next send. */}
        {retired && <div className="resume-fail-banner" role="status">Pi is unavailable in this version. Saved history is read-only.</div>}

        {/* plan usage-limit notice — the session stays live behind it */}
        {limitNotice !== null && <UsageLimitBanner message={limitNotice} onDismiss={dismissLimitNotice} />}

        {/* session-switch-loader FR-7: the ONLY motion in the pane besides the
            composer caret — mounts/unmounts with the skeleton below (same gate,
            same suppression). Indeterminate: no aria-valuenow. */}
        {showSkeleton && (
          <div className="conv-hydrating-bar" role="progressbar" aria-label="restoring transcript">
            <Stitch />
          </div>
        )}

        {/* transcript */}
        <div className="conv-transcript-wrap">
          <div
            ref={scrollRef}
            onScroll={onScroll}
            className="scz conv-scroll"
            // mac-text-selection FR-1: .conv-scroll already sets `user-select: text`;
            // WKWebView needs the -webkit- prefixed form too — see
            // TRANSCRIPT_TEXT_SELECT_STYLE.
            style={TRANSCRIPT_TEXT_SELECT_STYLE}
          >
            {hydrationError ? (
              <Centered>
                <span className="conv-error-text">{hydrationError}</span>
              </Centered>
            ) : showSkeleton ? (
              // session-switch-loader FR-1: the third branch — ordered after the
              // error branch and before the welcome branch (FR-1's literal
              // ordering), so a session that later resolves EMPTY still shows
              // the welcome header, not a frozen skeleton.
              <TranscriptSkeleton />
            ) : hydrated && state.blocks.length === 0 ? (
              // design 7a: the framed welcome block stands in for the transcript
              // until the first turn — see WelcomeBlock for what it states.
              <div className="conv-item">
                {retired ? <Centered>No saved transcript is available.</Centered> : <WelcomeBlock sessionId={sessionId} />}
              </div>
            ) : (
              // design 9a: the transcript is a list of TURNS. A card (approval,
              // question, command output) still renders at this level — it is the
              // transcript stopping, not a paragraph of a reply.
              <>
                {/* transcript-scale FR-12: the earlier-blocks row, first child of
                    the reading column, above the oldest rendered block. */}
                {earlierRow.visible && (
                  <EarlierBlocksRow count={earlierRow.count} onActivate={activateEarlier} inert={inert} />
                )}
                <SubagentRunsContext.Provider value={subagentLines}>
                {entries.map((entry) => {
                  if (entry.kind === 'earlier') {
                    return <EarlierTurnsLabel key={entry.key} count={entry.count} from={entry.from} to={entry.to} />;
                  }
                  if (entry.kind === 'digest') {
                    return (
                      <TurnDigestRow
                        key={`digest:${entry.digest.promptId}`}
                        digest={entry.digest}
                        open={entry.open}
                        provider={speaker?.provider ?? null}
                        inert={inert}
                        onToggle={toggleTurn}
                      />
                    );
                  }
                  const { item, index: i } = entry;
                  return (
                    // FRAN-42: a standalone card (approval, question, command
                    // output) arrives as a whole; a turn arrives piece by piece
                    // inside Turn, so its item opts out (`off`).
                    <Arrive
                      key={item.kind === 'turn' ? item.turnId : item.block.blockId}
                      id={item.kind === 'turn' ? item.turnId : item.block.blockId}
                      off={item.kind === 'turn'}
                      className="conv-item"
                    >
                      {item.kind === 'turn' ? (
                        // transcript-perf FR-4: the ticking clock reaches only the
                        // turn actually streaming; every settled turn gets a frozen
                        // value `turnSpanMs` never reads, so Turn's memo bails and a
                        // 1s tick re-renders exactly one Turn.
                        <Turn
                          turn={item}
                          model={meta?.model.label}
                          userInitials={userInitials}
                          speaker={speaker}
                          now={turnIsStreaming(item) ? transcriptClock : 0}
                          promptAt={promptStampFor(items, i)}
                          sessionId={sessionId}
                          onOpenShell={onOpenShell}
                          planBlockId={
                            planBlockId !== null && item.blocks.some((b) => b.blockId === planBlockId)
                              ? planBlockId
                              : undefined
                          }
                          // Two primitives, not an object, so Turn's memo still bails on a token.
                          briefBlockId={briefId !== null && item.blocks.some((b) => b.blockId === briefId) ? briefId : undefined}
                          briefKey={ticketKey}
                          // Like planBlockId: only the turn holding the row gets it,
                          // so every other Turn's memo still bails.
                          rowOverride={
                            overrideId !== null && item.blocks.some((b) => b.blockId === overrideId)
                              ? toolRowOverride
                              : undefined
                          }
                        />
                      ) : overrideId !== null && item.block.blockId === overrideId ? (
                        toolRowOverride!.node
                      ) : (
                        <Block b={item.block} sessionId={sessionId} onOpenShell={onOpenShell} />
                      )}
                    </Arrive>
                  );
                })}
                </SubagentRunsContext.Provider>
              </>
            )}
          </div>

          {!isPinned && <JumpToLatestChip count={newSinceUnpin} onClick={jumpToLatest} />}
        </div>

        {/* input bar — split-session FR-6: an unfocused pane renders the SAME
            composer, not a substitute strip. transcript-perf FR-1: every bit of
            composer-owned state (input, popup, history walk, attachments, the
            pending-queue strip) now lives inside ComposerPane, so a keystroke
            never reaches this component's own render. */}
        {aboveComposer}

        {!retired && <ComposerPane
          sessionId={sessionId}
          inert={inert}
          visible={visible}
          onFocusRequest={onFocusRequest}
          inertFooter={inertFooter}
          status={status}
          errorMessage={errorMessage}
          hasPendingQuestion={hasPendingQuestion}
          hasPendingPermission={hasPendingPermission}
          commands={commands}
          meta={meta}
          dispatch={dispatch}
          setPinned={setPinned}
          showSkeleton={showSkeleton}
          idlePlaceholder={composerPlaceholder}
        />}
      </div>
      </ArrivalLedgerContext.Provider>
    </TranscriptSession.Provider>
  );
}

const NO_OPENED: ReadonlySet<string> = new Set();

/** The hydration-failure notice — the only thing left that stands alone. */
function Centered({ children }: { children: React.ReactNode }) {
  return <div className="conv-item conv-centered">{children}</div>;
}

// The per-block renderer moved to ./Block.tsx — agent-tab renders a subagent's
// transcript with the same component, so there is exactly one of it.
