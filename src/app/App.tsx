import { Fragment, useCallback, useEffect, useState } from 'react';
import { startAccountFeed } from '../features/accounts/accounts';
import AgentsPanel from '../features/agents/AgentsPanel';
import { agentIdFromTab, tabsForSession } from '../lib/agent-tab';
import AdoptCloudSessionModal from '../features/cloud-sessions/AdoptCloudSessionModal';
import CodeBackground from '../features/code/CodeBackground';
import CodeView from '../features/code/CodeView';
import CohorteActionsMenu from '../features/cohorte/CohorteActionsMenu';
import { initCohorteFeed } from '../features/cohorte/cohorteFeed';
import { initJiraFeed } from '../lib/jiraStore';
import { consumeJiraEvent } from '../features/jira/cp4-feed';
import HandBackHost from '../features/jira/HandBackDialog';
import { registerCohortePaletteCommands } from '../features/cohorte/cohortePaletteCommands';
import { useCohorteActionsShortcut } from '../features/cohorte/useCohorteActionsShortcut';
import { useCohorteWatch } from '../features/cohorte/useCohorteWatch';
import ExtensionsModal from '../features/extensions/ExtensionsModal';
import { detectionRoot, initExtensionEvents, refreshExtensions } from '../features/extensions/extensionsFeed';
import McpPanel from '../features/mcp/McpPanel';
import { initNotifications } from '../features/notifications/notifications';
import { initAudioCues } from '../features/notifications/sound';
import { initOrchestratorFeed } from './orchestrator-feed';
import PaletteRoot from '../features/palette/PaletteView';
import { registerBuiltinCommands } from '../features/palette/paletteCommands';
import PermissionsModal from '../features/permissions/PermissionsModal';
import ProfilesModal from '../features/profiles/ProfilesModal';
import { loadProfiles } from '../features/profiles/profiles';
import SessionSettingsSheet from '../features/sessions/SessionSettingsSheet';
import type { SessionSettingsCarryOver } from '../features/sessions/session-settings';
import Sidebar from '../features/sessions/Sidebar';
import { initShellEvents } from '../lib/shellStore';
import SkillsPanel from '../features/skills/SkillsPanel';
import UpdateModal from '../features/update/UpdateModal';
import { checkUpdateOnLaunch } from '../features/update/update';
import WorkflowsPanel from '../features/workflows/WorkflowsPanel';
import { appSetWindowTheme, onRemoteEvent } from '../lib/api';
import { useWindowWidth } from '../lib/hooks/useWindowWidth';
import { focusedSessionId, layoutRegime, paneCount, paneSlotAt } from '../lib/layoutStore';
import { basename } from '../lib/path';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { clampRosterWidth } from '../lib/rosterWidth';
import { useStore } from '../lib/store';
import { useSessionPanelOpen } from '../lib/hooks/useSessionPanelOpen';
import './app.css';
import AppBar from './AppBar';
import { dividerGridArea, isAppScopedTab, isPanelTab, PANEL_TABS, paneGridArea, shellColumns, showsPanes } from './appShell';
import MainPaneBody from './MainPaneBody';
import RosterDivider from './RosterDivider';
import SessionRail from './SessionRail';
import SessionHeader from './SessionHeader';
import SessionPanel from './session-panel/SessionPanel';
import SettingsView from './settings/SettingsView';
import { isSettingsOpen } from './settings/settings-nav';
import SplitDivider from './SplitDivider';
import SplitPane from './SplitPane';
import AppBoot from './AppBoot';
import { useAppIdentity } from './useAppIdentity';
import { useAppShortcuts } from './useAppShortcuts';
import { useDiffBadge } from './useDiffBadge';

// Register the built-in palette commands once, before first paint (FR-6).
registerBuiltinCommands();
// cohorte-native-v4 FR-37: registered after the built-ins, so they list last.
registerCohortePaletteCommands();

/** design 7a: the four dissolved right-column panes, in roster-row order. */
const PANELS = {
  agents: AgentsPanel,
  mcp: McpPanel,
  skills: SkillsPanel,
  workflows: WorkflowsPanel,
} as const;

function AppShell() {
  const activeSessionId = useStore((s) => s.activeSessionId);
  // loaders: gates the SESSION empty state between "boot, still hydrating"
  // and "loaded, no session picked" (MainPaneBody).
  const sessionsHydrated = useStore((s) => s.sessionsHydrated);
  const focusedPane = useStore((s) => s.focusedPane);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const mainTab = useStore((s) => s.mainTab);
  const setMainTab = useStore((s) => s.setMainTab);
  const theme = useStore((s) => s.theme);
  const showLeftPane = useStore((s) => s.showLeftPane);
  const toggleLeftPane = useStore((s) => s.toggleLeftPane);
  const newSessionOpen = useStore((s) => s.newSessionOpen);
  const setNewSessionOpen = useStore((s) => s.setNewSessionOpen);
  const newAgentOpen = useStore((s) => s.newAgentOpen);
  const setNewAgentOpen = useStore((s) => s.setNewAgentOpen);
  // cloud-sessions FR-14: opened from the pane [1] action AND ⌘K, so the modal
  // is rendered here like every other shared one.
  const adoptCloudOpen = useStore((s) => s.adoptCloudOpen);
  const setAdoptCloudOpen = useStore((s) => s.setAdoptCloudOpen);
  // Stable identity: the modal keys effects (its landing hand-off, its keydown
  // subscription) off this callback, and App re-renders on every store tick.
  const closeAdoptCloud = useCallback(() => setAdoptCloudOpen(false), [setAdoptCloudOpen]);
  // session-settings-sheet FR-19: opened from the run chip, the sidebar context
  // menu, the palette and ⌘,/Ctrl+,.
  const sessionSettingsId = useStore((s) => s.sessionSettingsId);
  const setSessionSettingsId = useStore((s) => s.setSessionSettingsId);
  // FR-13: "New session from these ↗" hands the edit sheet's session over to the
  // create sheet — App owns both, so it owns the handoff between them too.
  const [newSessionSeed, setNewSessionSeed] = useState<SessionSettingsCarryOver | undefined>(undefined);
  const activeProjectId = useStore((s) => s.activeProjectId);
  // projects FR-39: a switch into an empty project auto-opens the new-session
  // modal — these two settle what cancelling vs. creating does to the scope.
  const rollbackProjectSwitch = useStore((s) => s.rollbackProjectSwitch);
  const clearProjectSwitchRollback = useStore((s) => s.clearProjectSwitchRollback);
  const permissionsOpen = useStore((s) => s.permissionsOpen);
  const setPermissionsOpen = useStore((s) => s.setPermissionsOpen);
  const projects = useStore((s) => s.projects);
  const projectsOpen = useStore((s) => s.projectsOpen);
  const accountsOpen = useStore((s) => s.accountsOpen);
  // Settings (Projects + Accounts + MCP servers) is open while either flag is up.
  const settingsOpen = isSettingsOpen({ projectsOpen, accountsOpen });
  const profilesOpen = useStore((s) => s.profilesOpen);
  const setProfilesOpen = useStore((s) => s.setProfilesOpen);
  const setProfiles = useStore((s) => s.setProfiles);
  const updateModalOpen = useStore((s) => s.updateModalOpen);
  const setUpdateModalOpen = useStore((s) => s.setUpdateModalOpen);
  const setAccounts = useStore((s) => s.setAccounts);
  const upsertSession = useStore((s) => s.upsertSession);
  const setActiveSessionId = useStore((s) => s.setActiveSessionId);
  // extensions FR-9..FR-11: the `ext:<id>` tabs, after the view segment and
  // before the dynamic agent/workflow tabs. SessionRow derives the tab list
  // itself; App only opens one.
  const extensionsOpen = useStore((s) => s.extensionsOpen);
  const openExtTab = useStore((s) => s.openExtTab);
  // agent-tab FR-9: the dynamic per-subagent tabs, after the view segment.
  // fix-agent-view FR-1/FR-11: keyed by session now, and the session row only
  // shows them unsplit — so PANE 0's session is the right list here. Each
  // SplitPane reads its own.
  const agentTabs = useStore((s) => tabsForSession(s.agentTabs, s.activeSessionId));
  const closeAgentTab = useStore((s) => s.closeAgentTab);
  const clearAgentTabs = useStore((s) => s.clearAgentTabs);
  // split-by-4: panes 1..3. `activeSessionId`/`mainTab` are PANE 0's, unchanged —
  // so nothing below this line remounts when focus moves.
  const extraPanes = useStore((s) => s.extraPanes);
  const focusedPaneIndex = useStore((s) => s.focusedPaneIndex);
  const lastFocusedSessionId = useStore((s) => s.lastFocusedSessionId);
  const setPaneTab = useStore((s) => s.setPaneTab);
  const setFocusedPaneIndex = useStore((s) => s.setFocusedPaneIndex);
  const assignToFocusedPane = useStore((s) => s.assignToFocusedPane);
  // unbound-panes FR-9: the four entry points split by whether they name a
  // pane. The empty pane's affordance and the header menu's `Convert to shell…`
  // both act on a KNOWN index, so they go through `convertPaneToShell` here;
  // the palette command, the roster's project row and the header menu's `Open a
  // shell pane beside…` name none, so they call `openShellPane` themselves
  // (paletteCommands.ts / Sidebar.tsx / PaneHeaderMenu.tsx).
  const convertPaneToShell = useStore((s) => s.convertPaneToShell);
  const setPaneShellId = useStore((s) => s.setPaneShellId);
  // How the panes share the cell, dragged from the dividers between them: the
  // columns everywhere, the rows in the 2×2 regimes.
  const splitRatio = useStore((s) => s.splitRatio);
  const splitRowRatio = useStore((s) => s.splitRowRatio);
  const unsplit = useStore((s) => s.unsplit);
  const closePane = useStore((s) => s.closePane);
  const panes = paneCount({ extraPanes });
  const regime = layoutRegime(panes);
  // unbound-panes FR-1 — see `showsPanes`: OVERVIEW takes the main view over
  // full-width, and the panes wait underneath rather than being unsplit.
  const split = showsPanes(panes, mainTab);
  // resizable-sidebar: the roster's stored width (the user's intent, never
  // clamped by the viewport) and the viewport width the render clamp needs.
  const rosterWidth = useStore((s) => s.rosterWidth);
  const setRosterWidth = useStore((s) => s.setRosterWidth);
  const resetRosterWidth = useStore((s) => s.resetRosterWidth);
  const viewportWidth = useWindowWidth();
  // The shell's tracks + whether the roster is folded to its rail + whether
  // the handle renders at all (FR-11: not in the grid regime).
  const columns = shellColumns(regime, showLeftPane, rosterWidth, viewportWidth);
  const renderedRosterWidth = clampRosterWidth(rosterWidth, viewportWidth, regime);
  // FR-13: the session every pane-scoped consumer reads. Equals activeSessionId
  // whenever not split, so each of them is behaviour-identical outside split.
  // unbound-panes FR-12: falls back to `lastFocusedSessionId` while a shell
  // pane has focus, so nothing here blanks.
  const paneSessionId = focusedSessionId({
    activeSessionId,
    mainTab,
    extraPanes,
    focusedPaneIndex,
    lastFocusedSessionId,
  });

  // design 7a: the session row describes what you are LOOKING at, so it follows
  // the focused pane rather than the left one. Selected narrowly — App is the
  // ROOT of the tree, so subscribing to the whole `sessions` array here meant
  // any session's status/usage churn re-rendered everything down to the
  // composer's textarea. The patch actions only replace the touched entry, so
  // this reference only changes when the focused session itself does.
  const active = useStore((s) => s.sessions.find((session) => session.id === paneSessionId) ?? null);
  const activeAgentId = agentIdFromTab(mainTab);
  // Which of the four dissolved panes is on screen, if any.
  const panelTab = isPanelTab(mainTab);

  useEffect(() => {
    initShellEvents();
    // extensions FR-44: ONE app-wide subscription to francois://extensions/event.
    // App-wide rather than per-section because a log-tail stream outlives its
    // section by the FR-43 grace period.
    initExtensionEvents();
    // notifications FR-5: one app-wide subscription to francois://session/event
    // (idempotent — a second mount effect never double-registers).
    initNotifications();
    // audio-cues FR-5: the audio sink registers as a second consumer of the
    // same shared trigger source (trigger.ts) — no gesture needed to init,
    // only to actually hear the first tone (FR-10).
    initAudioCues();
    // cohorte-native-v4 FR-20: ONE app-wide subscription to francois://cohorte/event.
    initCohorteFeed();
    // jira-cohorte-bridge FR-20b: the CP4 notice rides the one Jira subscription.
    initJiraFeed(consumeJiraEvent);
    // orchestrator FR-21: ONE app-wide subscription to francois://orchestrator/event — feeds the
    // orchestratorStore and the trigger source above (after the sinks, so none misses a plan).
    initOrchestratorFeed();
  }, []);

  // cohorte-native-v4 FR-22: detection for every open project root and session cwd.
  useCohorteWatch();
  // cohorte-native-v4 FR-37: Ctrl/Cmd+Shift+C.
  useCohorteActionsShortcut();

  // multi-account §6: ONE app-wide registry feed — account_list at boot, then
  // francois://account/event. Everything that shows an account (the ACCOUNT
  // field, the sidebar badge, the app-row chip, the Accounts modal) reads the
  // store this writes, so no surface ever fetches the registry itself.
  useEffect(() => startAccountFeed(setAccounts), [setAccounts]);

  // session-profiles: app-scoped registry (FR-2 — shared across every
  // account), hydrated once at boot. No event channel (spec §5 preamble) — the
  // Profiles modal re-reads after every mutation of its own.
  useEffect(() => {
    void loadProfiles(setProfiles);
  }, [setProfiles]);

  // self-update FR-7: ONE check when the shell mounts, and it is SILENT on
  // failure — a launch-time network blip must not shout. The helper itself is
  // idempotent per app run, so StrictMode's double mount still checks once.
  useEffect(() => {
    void checkUpdateOnLaunch();
  }, []);

  const { home, appVersion } = useAppIdentity(active?.name);

  // extensions FR-4/FR-11: one `extensions_list` per project root. Re-runs when
  // the active session's root changes (FR-12's re-scope) and on a session going
  // away (root null ⇒ nothing NEW is offered; an open tab is untouched).
  const extRoot = detectionRoot(active);
  useEffect(() => {
    void refreshExtensions(extRoot);
  }, [extRoot]);

  // FR-13: the name the `not available in <project>` copy carries — the
  // registered project when the session has one, else the root's basename.
  const activeProjectName = active
    ? ((active.projectId ? (projects.find((p) => p.id === active.projectId)?.name ?? null) : null) ?? basename(active.cwd))
    : null;

  // Keep the native caption bar painted to match --bg-app for the active theme
  // (white in light, dark otherwise). Runs on mount and every toggle; no-op off Windows.
  useEffect(() => {
    void appSetWindowTheme(theme).catch(() => {});
  }, [theme]);

  // remote-control: ONE app-wide subscription, not per-session — a host keeps
  // running for a session the user has navigated away from, and `starting` →
  // `active` (the URL landing) must be recorded whichever session is on screen.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let live = true;
    void onRemoteEvent((e) => {
      if (e.type === 'remote.status') {
        useStore.getState().mergeRemote({ sessionId: e.sessionId, state: e.state });
      }
    }).then((unsub) => {
      if (!live) unsub();
      else unlisten = unsub;
    });
    return () => {
      live = false;
      if (unlisten) unlisten();
    };
  }, []);

  // The session row's DIFF badge — and the palette's view-diff hint, which this
  // hook also feeds, hence the FOCUSED session (FR-7).
  const diffCount = useDiffBadge(paneSessionId);

  useAppShortcuts({
    newSessionOpen,
    adoptCloudOpen,
    newAgentOpen,
    permissionsOpen,
    projectsOpen,
    accountsOpen,
    sessionSettingsOpen: sessionSettingsId !== null,
    updateModalOpen,
    extensionsOpen,
    setNewSessionOpen,
    setNewAgentOpen,
    setFocusedPane,
    setMainTab,
  });

  // overview: widening the board's scope back to "All projects" is a zoom-OUT —
  // there is no longer one project in view, so the main pane goes back to the
  // dashboard instead of whichever session was last selected. Scoping DOWN to a
  // project leaves the tab alone (you may well be mid-conversation), and clicking
  // any session card leaves OVERVIEW again (Sidebar.selectSession). This also
  // covers §7 case 16 — the active project being removed falls back to All.
  useEffect(() => {
    if (activeProjectId === null) {
      // agent-tab FR-14: widening back to All projects closes every agent tab —
      // their agentIds are scoped to whichever session was active, and none of
      // that is still in view once the board zooms out.
      clearAgentTabs();
      // unbound-panes FR-1 (supersedes split-by-4 FR-21, deleted): widening to
      // All projects no longer leaves split — the panes, their focus and their
      // tabs are untouched; only the roster and OVERVIEW re-filter.
      setMainTab('overview'); // wins over clearAgentTabs' own fallback
    }
  }, [activeProjectId, setMainTab, clearAgentTabs]);

  // permission-guardrails: the rules editor needs a session (the local tier is
  // its cwd). If the last session is removed while it is open the modal unmounts
  // without ever calling onClose, so `permissionsOpen` would stay true and keep
  // suppressing the single-letter globals with nothing on screen.
  useEffect(() => {
    if (permissionsOpen && !paneSessionId) setPermissionsOpen(false);
  }, [permissionsOpen, paneSessionId, setPermissionsOpen]);

  const mainFocused = focusedPane === 'main';
  // redesign "Graphite & Signal": the session header and the right-hand session
  // panel belong to the Sessions view; the OVERVIEW dashboard takes the whole
  // workspace.
  const showSessionPanel = useSessionPanelOpen();
  const sessionView = !isAppScopedTab(mainTab);
  const codeView = mainTab === 'code' && !settingsOpen;

  return (
    <div className="app-root">
      {/* Figma 32 · App boot: owns the window until the fleet's first hydration settles. */}
      {!sessionsHydrated && <AppBoot appVersion={appVersion} />}
      {/* redesign "Graphite & Signal": ONE app bar (app-scoped). The
          session-scoped chrome is the SessionHeader at the top of the main
          column, below. */}
      <AppBar appVersion={appVersion} />

      {/* body: roster + one main cell. No right column — 7a folds [3]–[6] into
          the roster's own rows, which is what gives the terminal the width.
          split-by-4 FR-2: split pays ~340px for its second pane by narrowing
          the roster; folded, the roster is still the 56px rail (shellColumns). */}
      {/* redesign Settings 21–23: the Settings view replaces the body while one
          of its flags is up (settings/settings-nav.ts). The grid stays mounted
          underneath — the roster owns the session-cache subscriptions. */}
      {settingsOpen && <SettingsView home={home} paneSessionId={paneSessionId} />}
      {/* code-editor FR-2: the Code tab replaces the body too — explorer + editor,
          no roster, no session panel. The grid stays mounted underneath, exactly
          as under Settings. */}
      {codeView && <CodeView />}
      <div className="app-grid" style={{ gridTemplateColumns: columns.template, display: settingsOpen || codeView ? 'none' : undefined }}>
        {/* The folded roster — split-by-4 FR-6's 56px tile rail. Rendered BEFORE
            the column so it takes the first track: a `display:none` element
            generates no grid item. */}
        {columns.leftRail && (
          <SessionRail
            onSelect={(id) => {
              if (focusedPaneIndex > 0) assignToFocusedPane(id);
              else setActiveSessionId(id);
            }}
          />
        )}
        {/* Hidden, never unmounted: the roster owns the session-cache subscriptions. */}
        <div className="app-col-left" style={{ display: showLeftPane ? undefined : 'none' }}>
          <ErrorBoundary label="Sessions list">
            <Sidebar home={home} />
          </ErrorBoundary>
        </div>

        {/* resizable-sidebar FR-11: no handle in the grid regime — split-by-4
            already forces the roster to the rail there, and a handle fighting
            that setter would be two owners of the same flag. */}
        {columns.showHandle && (
          <RosterDivider
            regime={regime}
            viewportWidth={viewportWidth}
            renderedWidth={renderedRosterWidth}
            showLeftPane={showLeftPane}
            toggleLeftPane={toggleLeftPane}
            setRosterWidth={setRosterWidth}
            resetRosterWidth={resetRosterWidth}
          />
        )}

        <div className="app-workspace">
          <div className="app-main-cell">
            <ErrorBoundary label="Session" resetKey={paneSessionId}>
            {/* Figma 17 · Subagent drill-in: a single pane reading a subagent
                trades the session header for AgentView's own (back · breadcrumb
                · name · state · stop). Split panes keep it — there it names the
                focused session, not the pane reading the agent. */}
            {sessionView && !(activeAgentId !== null && !split) && (
              <SessionHeader
                active={active}
                mainTab={mainTab}
                setMainTab={setMainTab}
                diffCount={diffCount}
                agentTabs={agentTabs}
                closeAgentTab={closeAgentTab}
                openExtTab={openExtTab}
                home={home}
              />
            )}
            <div className="app-main-body">
              {/* The four dissolved panes. ALWAYS mounted — their feeds publish the
                  counts the roster rows read, and re-subscribing on every tab switch
                  would both flicker the counts and double the IPC.
                  …and always mounted across a SESSION switch too: each panel is
                  handed `sessionId` as a prop rather than keyed by it, because a key
                  here contradicted the sentence above — every switch remounted all
                  four and re-ran four hydrations. Each of them resets its own
                  per-session state off that prop (the feed hooks' `[sessionId]`
                  effects plus the panels' own selection/overlay resets), which is
                  what makes the key unnecessary. */}
              <section
                className="app-main-section app-panel-host"
                style={{ display: panelTab ? undefined : 'none', borderColor: mainFocused ? 'var(--border-focus)' : 'var(--border-2)' }}
                onClick={() => setFocusedPane('main')}
              >
                {PANEL_TABS.map((pane) => {
                  const Panel = PANELS[pane];
                  return (
                    <div key={pane} className="app-panel-slot" style={{ display: mainTab === pane ? undefined : 'none' }}>
                      <Panel sessionId={paneSessionId} />
                    </div>
                  );
                })}
              </section>

              <div className="app-main-view" style={{ display: panelTab ? 'none' : undefined }}>
                {/* split-by-4 FR-1/FR-2: one section per pane, in a 1fr row at two
                    panes and a 2×2 grid above; otherwise the single pane. Each split
                    pane keeps its own header + tab strip — the session row's view
                    segment steps aside (SessionRow). Every split regime is
                    resizable: the panes share the cell in the ratios their dividers
                    were last dragged to (50/50 by default), and each gutter track IS
                    a handle — hence gap: 0 on the modifiers. The 2×2 also splits its
                    rows, so it carries a second handle. */}
                {split ? (
                  <div
                    className={regime === 'grid' ? `app-split-grid app-split-grid--${panes}` : 'app-split-grid app-split-grid--2'}
                    style={{
                      gridTemplateColumns: `${splitRatio}fr var(--split-gutter, var(--space-12)) ${1 - splitRatio}fr`,
                      ...(regime === 'grid'
                        ? { gridTemplateRows: `${splitRowRatio}fr var(--split-gutter, var(--space-12)) ${1 - splitRowRatio}fr` }
                        : null),
                    }}
                  >
                    {/* The row handle first, so the column handle — which spans the
                        full height at four panes — wins the cell where the two cross. */}
                    {regime === 'grid' && <SplitDivider axis="y" area={dividerGridArea('y', panes)} />}
                    {Array.from({ length: panes }, (_, i) => (
                      <Fragment key={i}>
                        {/* Placed explicitly above two panes; at two, DOM order
                            (pane, handle, pane) fills the three tracks by itself. */}
                        {i === 1 && <SplitDivider axis="x" area={dividerGridArea('x', panes)} />}
                        <SplitPane
                          index={i}
                          area={paneGridArea(i, panes)}
                          slot={paneSlotAt({ activeSessionId, mainTab, extraPanes }, i)}
                          focused={focusedPaneIndex === i}
                          dense={regime === 'grid'}
                          home={home}
                          onFocus={() => setFocusedPaneIndex(i)}
                          onTab={(t) => setPaneTab(i, t)}
                          // Graphite redesign: a grid pane carries its Conversation /
                          // Changes / Terminal tabs too now, so promoting it keeps the
                          // tab it was actually showing, as in the two-pane split.
                          onPromote={() => unsplit(i)}
                          onClose={() => closePane(i)}
                          onReviewDiff={() => unsplit(i, 'diff')}
                          // unbound-panes FR-9: the empty pane's "open a shell here"
                          // and the pane header menu's "convert to shell" both turn
                          // THIS pane into a shell pane directly — it is already the
                          // slot the user picked, so there is no "fill the first
                          // empty pane" ambiguity here (that's `openShellPane`'s job
                          // for the palette/roster entry points, which name no pane).
                          onConvertToShell={(projectId) => convertPaneToShell(i, projectId)}
                          onShellSpawned={(shellId) => setPaneShellId(i, shellId)}
                        />
                      </Fragment>
                    ))}
                  </div>
                ) : (
                  <section
                    onClick={() => setFocusedPane('main')}
                    className="app-main-section"
                    style={{ borderColor: mainFocused ? 'var(--border-focus)' : 'var(--border-2)' }}
                  >
                    <MainPaneBody
                      mainTab={mainTab}
                      activeAgentId={activeAgentId}
                      active={active}
                      home={home}
                      setMainTab={setMainTab}
                      projectName={activeProjectName}
                      sessionsHydrated={sessionsHydrated}
                    />
                  </section>
                )}
              </div>
            </div>
            </ErrorBoundary>
          </div>
          {sessionView && showSessionPanel && (
            <ErrorBoundary label="Session panel" resetKey={paneSessionId}>
              <SessionPanel session={active} />
            </ErrorBoundary>
          )}
        </div>
      </div>

      {/* projects FR-39: this modal is also what a switch into an EMPTY project
          opens, so cancelling it has to undo that switch. Both handlers are
          no-ops for every other way the modal is opened (`n`, the palette, the
          roster button) — nothing is pending then. `onCreated` runs BEFORE the
          modal's own `onClose`, so clearing there is what makes the rollback
          below stand down once a session actually exists. */}
      {/* jira-tickets FR-36 (JI-8): the one Hand back modal, opened by requestHandBack() — the Ticket tab's footer. */}
      <HandBackHost />

      {newSessionOpen && (
        <SessionSettingsSheet
          mode="create"
          seed={newSessionSeed}
          onClose={() => {
            setNewSessionOpen(false);
            setNewSessionSeed(undefined);
            rollbackProjectSwitch();
          }}
          onCreated={(m) => {
            upsertSession(m);
            // Unconditional, and BEFORE the guard below: standing the rollback
            // down is owed to the session having been created, not to the modal
            // still being open.
            clearProjectSwitchRollback();
            if (!useStore.getState().newSessionOpen) return;
            // split-by-4 FR-19: a new session lands in the FOCUSED pane, like
            // every other "assign a session" path (roster click/⏎, the rail, the
            // palette) — creating one from pane 3 must not silently replace
            // pane 0's session.
            if (focusedPaneIndex > 0) assignToFocusedPane(m.id);
            else setActiveSessionId(m.id);
          }}
        />
      )}

      {/* cloud-sessions FR-14: the adopt modal. Needs NO session — adoption is
          what brings one into the fleet — so it is gated on the flag alone. */}
      {adoptCloudOpen && <AdoptCloudSessionModal onClose={closeAdoptCloud} />}

      {/* session-settings-sheet FR-19: the settings sheet in EDIT mode, keyed to
          the session so a second open always restarts from its current values.
          Rendered here because every entry point (run chip, row context menu,
          ⌘,/Ctrl+,, ⌘K) opens the same one. session-settings-sheet FR-13: "New
          session from these ↗" closes this and reopens the create sheet above,
          pre-filled. */}
      {sessionSettingsId !== null && (
        <SessionSettingsSheet
          key={sessionSettingsId}
          mode="edit"
          sessionId={sessionSettingsId}
          onClose={() => setSessionSettingsId(null)}
          onCarryOver={(seed) => {
            setSessionSettingsId(null);
            setNewSessionSeed(seed);
            setNewSessionOpen(true);
          }}
        />
      )}

      {/* permission-guardrails FR-26: the rules editor. Needs a session (the
          local tier is its cwd), so it closes itself if the session goes away. */}
      {permissionsOpen && paneSessionId && (
        <PermissionsModal sessionId={paneSessionId} onClose={() => setPermissionsOpen(false)} />
      )}

      {/* session-profiles: the Profiles modal, sibling to Projects. Needs NO
          session — a profile is authored whether or not anything is running. */}
      {profilesOpen && <ProfilesModal onClose={() => setProfilesOpen(false)} />}

      {/* extensions FR-56: the Extensions modal, from ⌘K and the app row. Needs
          NO session — every registry entry is listed either way, undetected ones
          included; only `Re-detect` requires a root. */}
      {extensionsOpen && <ExtensionsModal root={extRoot} projectName={activeProjectName} />}

      {/* cohorte-native-v4 FR-37: the Cohorte actions menu; renders nothing while closed. */}
      <CohorteActionsMenu />

      {/* self-update FR-10: opened by the app row's version chip and by the
          palette's `Check for updates`. Needs no session. */}
      {updateModalOpen && <UpdateModal onClose={() => setUpdateModalOpen(false)} />}

      {/* code-editor FR-12/FR-13/§7: the editor event feed, the window close
          guard and its prompts — app-wide, because dirty buffers outlive the tab. */}
      <CodeBackground />

      <ErrorBoundary label="Command palette">
        <PaletteRoot />
      </ErrorBoundary>
    </div>
  );
}

// Last resort: a throw outside every pane-level boundary above (the app bar,
// the modals) still shows a message instead of a blank webview.
export default function App() {
  return (
    <ErrorBoundary label="Francois">
      <AppShell />
    </ErrorBoundary>
  );
}
