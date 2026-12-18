import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isBusyStatus } from '../../../contract/fleet-board';
import type { SessionMeta } from '../../../contract/common';
import type { EditorId } from '../../../contract/open-in-vscode';
import { filterSessionsInProject } from '../../lib/session-scope';
import { sessionOpenInEditor, sessionRemove, sessionWorktreeStatus } from '../../lib/api';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { conductingOrchestratorIds, rosterAttentionIds } from '../../lib/orchestrator-attention';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { focusedSessionId, MAX_PANES, paneCount, paneIndicesOf } from '../../lib/layoutStore';
import { EMPTY_PANEL_COUNTS, type CountedPane } from '../../lib/panelCountsStore';
import { abbreviate, pathKey } from '../../lib/path';
import { projectHue, projectMonogram } from '../../lib/project-tile';
import { useStore } from '../../lib/store';
import { AdoptCloudButton } from '../cloud-sessions/AdoptCloudButton';
import { showToast } from '../palette/palette';
import { prunePaletteSession } from '../palette/paletteData';
import { visibleSessions } from '../projects/projects';
import { getEditorList } from './editors';
import { FilterInput } from './FilterInput';
import { loadCollapsedTiers, persistCollapsedTiers, withGroupTiers } from './group-tier';
import { placeOrchestratorChildren } from './orchestrator-placement';
import { placeTicketSessions } from './ticket-placement';
import { foldTrees, loadCollapsedTrees, persistCollapsedTrees, toggleCollapsedTree } from './tree-fold';
import { fleetPulse, type PulseSegment } from './fleet-pulse';
import { FleetPulse } from './FleetPulse';
import { childWorktreeOf, fleetChildren, fleetProblemsMessage, removeFleetChildren, type FleetCheck, type FleetRemovalProblem } from './fleet-removal';
import { bulkRemovalPlan, bulkRemovalSessions, bulkRemovalView, nextPicks, removeSessions, type BulkRemovalPlan, type PickMode } from './bulk-removal';
import { BulkRemoveBar } from './BulkRemoveBar';
import { foldIdle, loadOpenedFolds, persistOpenedFolds } from './idle-fold';
import { hydrateTicketWork, listScope, useJiraStore } from '../../lib/jiraStore';
import { pickUpCountLabel, rosterTicketMode } from '../jira/ticket-roster';
import { requestTicketTask } from '../jira/ticket-task-request';
import type { RosterRowContext } from './roster-context';
import { groupKeyFor, pathLeaf, sortSessionsByProject } from './roster-groups';
import { paneBadgeLabel } from './roster-row';
import { RosterGate } from './RosterGate';
import { SessionContextMenu, type MenuState } from './SessionContextMenu';
import './sidebar.css';
import {
    rosterCursorRows,
    groupSessionsByState,
    loadCollapsedStates,
    persistCollapsedStates,
} from './state-groups';
import { openFeature } from '../cohorte/actions';
import { isCohorteTab } from '../cohorte/tab';
import { useCohorteRoster } from '../cohorte/useCohorteRoster';
import { StateRosterBody } from './StateRosterBody';
import { useRosterPulls } from './useRosterPulls';
import { useRosterMotion } from './useRosterMotion';
import { useRowCursorAnchor, useRowCursorClamp } from './useRowCursorClamp';
import { useSessionFleetSync } from './useSessionFleetSync';
import { useSidebarKeyboard } from './useSidebarKeyboard';
import { sessionIsRetired } from '../../lib/runtimeCapability';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { ScopeControl } from './ScopeControl';

/**
 * design 7a: the right column is dissolved into four destinations under the
 * roster. They are NOT session cards — no status, no card surface — so the
 * roster still reads as a list of sessions with a small index beneath it.
 *
 * 12b folds the four rows onto ONE line, and the icons go with the fold: four
 * labels, four counts and four glyphs do not fit across 276px, and a label
 * clipped to "Age…" is worse than no icon at all.
 */
const PANE_ROWS: readonly { pane: CountedPane; label: string; key: number }[] = [
  { pane: 'mcp', label: 'MCP', key: 4 },
  { pane: 'skills', label: 'Skills', key: 5 },
];

// pane [1] — the fleet board (Mission Control). Evolves the sessions-sidebar row
// list into rich per-session status cards, aggregated from existing channels
// (specs/fleet-board.md). Preserves every sessions-sidebar behaviour.

export default function Sidebar({ home }: { home: string }) {
  const sessions = useStore((s) => s.sessions);
  const sessionsHydrated = useStore((s) => s.sessionsHydrated);
  const removeSessionFromCache = useStore((s) => s.removeSession);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const setActiveSessionId = useStore((s) => s.setActiveSessionId);
  const sidebarFilter = useStore((s) => s.sidebarFilter);
  const setSidebarFilter = useStore((s) => s.setSidebarFilter);
  const focusedPane = useStore((s) => s.focusedPane);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const newSessionOpen = useStore((s) => s.newSessionOpen);
  // cloud-sessions FR-14: the adopt modal owns ↑/↓ while it is up.
  const adoptCloudOpen = useStore((s) => s.adoptCloudOpen);
  // session-settings-sheet FR-19: the sheet owns the keyboard while it is up.
  const sessionSettingsOpen = useStore((s) => s.sessionSettingsId !== null);
  // projects FR-27: the board's project scope (null = All projects).
  const activeProjectId = useStore((s) => s.activeProjectId);
  const projects = useStore((s) => s.projects);
  // project-groups FR-11: the roster's second tier.
  const groupRegistry = useStore((s) => s.groups);
  const projectsOpen = useStore((s) => s.projectsOpen);
  const setMainTab = useStore((s) => s.setMainTab);
  // Per-session derived figures NOT on SessionMeta: diff file count + running
  // agents (FR-4). Written by useSessionFleetSync (this pane owns the only
  // session/diff event subscription) but HELD IN THE STORE — the OVERVIEW
  // dashboard reads the same numbers and a second subscription would double
  // every diff seed.
  const derived = useStore((s) => s.derived);
  // An open PR on a session's branch marks its row; archived rows are not probed.
  const liveSessions = useMemo(() => sessions.filter((s) => s.status !== 'done'), [sessions]);
  const pulls = useRosterPulls(liveSessions);
  // split-by-4: the roster badges every paned session (FR-22) and assigns a pick
  // to the FOCUSED pane (FR-19).
  const extraPanes = useStore((s) => s.extraPanes);
  const focusedPaneIndex = useStore((s) => s.focusedPaneIndex);
  const assignToFocusedPane = useStore((s) => s.assignToFocusedPane);
  const openInNewPane = useStore((s) => s.openInNewPane);
  const panes = paneCount({ extraPanes });

  const [menu, setMenu] = useState<MenuState | null>(null);
  // Rows picked for a bulk removal (Ctrl/Cmd-click toggles, Shift-click extends from the anchor).
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const pickAnchor = useRef<string | null>(null);
  const [bulk, setBulk] = useState<BulkState>(BULK_IDLE);
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  // projects FR-27: the project filter applies BEFORE the '/' name/path filter —
  // the two compose by AND, and the pane header count reflects both. The
  // composition itself lives in visibleSessions() so it can be unit-tested.
  const inProject = useMemo(
    () => filterSessionsInProject(sessions, activeProjectId),
    [sessions, activeProjectId],
  );

  // On "All projects" the rows cluster by project inside each state band, so
  // one repo's sessions sit together instead of interleaving with the others.
  const inScope = useMemo(() => {
    const visible = visibleSessions(sessions, activeProjectId, sidebarFilter);
    return activeProjectId === null ? sortSessionsByProject(visible, projects) : visible;
  }, [sessions, activeProjectId, sidebarFilter, projects]);

  // design 12b: the roster groups by STATE and nothing else, so a blocked
  // session can never be the fourth row down behind two repos you are not
  // looking at. ARCHIVED starts collapsed (state-groups' own record).
  // A turn that finished while you were elsewhere floats to the top of IDLE.
  const unseenTurns = useStore((s) => s.unseenTurns);
  // cohorte-native-v4 FR-35: a session linked to a waiting Cohorte feature joins WAITING ON YOU.
  const cohorte = useCohorteRoster(inScope, projects.find((p) => p.id === activeProjectId)?.root ?? null);
  // orchestrator FR-21 / FRAN-71: an orchestrator with a pending plan or a spent budget joins it too
  // (fleets are hydrated app-wide by src/app/orchestrator-feed.ts, so this holds without opening the
  // session). FRAN-70: one that is conducting reads RUNNING between its own turns.
  const fleets = useOrchestratorStore((s) => s.fleets);
  const stateNodes = useMemo(() => {
    const attention = new Set([...cohorte.bySession.keys(), ...rosterAttentionIds(inScope, fleets)]);
    const running = new Set([...cohorte.driving, ...conductingOrchestratorIds(sessions, fleets)]);
    return groupSessionsByState(inScope, unseenTurns, attention, running);
  }, [inScope, sessions, unseenTurns, cohorte, fleets]);
  const [collapsedStates, setCollapsedStates] = useState<ReadonlySet<string>>(loadCollapsedStates);
  const [collapsedTiers, setCollapsedTiers] = useState<ReadonlySet<string>>(loadCollapsedTiers);
  const [openedFolds, setOpenedFolds] = useState<ReadonlySet<string>>(loadOpenedFolds);
  const [collapsedTrees, setCollapsedTrees] = useState<ReadonlySet<string>>(loadCollapsedTrees);

  // The painted model, in order: an orchestrator's children leave the bands for its tree (FRAN-70),
  // the bands split into group tiers (roster-group-tier), a ticket's sessions nest under its lead
  // (jira-tickets FR-25). Derived per render — paint only, nothing is stored.
  const { placedNodes, placement, ticketNested } = useMemo(() => {
    const orch = placeOrchestratorChildren(stateNodes, sessions, fleets);
    const tickets = placeTicketSessions(withGroupTiers(orch.nodes, projects, groupRegistry), sessions);
    return { placedNodes: tickets.nodes, placement: orch.placement, ticketNested: tickets.placement.nested };
  }, [stateNodes, projects, groupRegistry, sessions, fleets]);
  const ticketMode = useJiraStore(rosterTicketMode);
  // §6: the ticket rows' derived lines and the header read the work records — read each once.
  useEffect(() => {
    hydrateTicketWork(sessions);
  }, [sessions]);

  const focused = focusedPane === 'sidebar';
  const cursorAnchor = useRowCursorAnchor();
  const anchoredId = focused ? cursorAnchor[0].cursoredId : null;

  // FRAN-69: IDLE past its five most recent folds into `N older` — never the open session, one a
  // pane holds, or the row the keyboard is on.
  const opened = useMemo(() => {
    const ids = new Set<string>();
    if (activeSessionId !== null) ids.add(activeSessionId);
    for (const pane of extraPanes) if (pane.kind === 'session' && pane.sessionId !== null) ids.add(pane.sessionId);
    return ids;
  }, [activeSessionId, extraPanes]);
  const groupedStateNodes = useMemo(() => {
    const keep = new Set(opened);
    if (anchoredId !== null) keep.add(anchoredId);
    for (const id of picked) keep.add(id); // a picked row never folds out of sight
    return foldIdle(placedNodes, { keep, unseen: unseenTurns, nested: ticketNested, trees: placement.trees, opened: openedFolds });
  }, [placedNodes, opened, anchoredId, picked, unseenTurns, ticketNested, placement, openedFolds]);
  // A collapsed orchestrator card shows no tree, bar the lines of the sessions open in a pane or picked.
  const paintedTrees = useMemo(
    () => foldTrees(placement.trees, collapsedTrees, picked.size > 0 ? new Set([...opened, ...picked]) : opened),
    [placement, collapsedTrees, opened, picked],
  );

  // The FLAT painted order — what the keyboard cursor walks, so ↑/↓ always
  // follows what is actually on screen (a collapsed group's rows are not). The
  // Cohorte orphan rows (FR-35) lead it, as they lead the painted roster.
  const visible = useMemo(
    () => rosterCursorRows(groupedStateNodes, collapsedStates, collapsedTiers, cohorte.orphans, paintedTrees),
    [groupedStateNodes, collapsedStates, collapsedTiers, cohorte.orphans, paintedTrees],
  );

  // FRAN-65: counted before children move into their trees, so every session in view counts once.
  const pulse = useMemo(() => fleetPulse(stateNodes, unseenTurns, cohorte.orphans.length), [stateNodes, unseenTurns, cohorte.orphans]);

  // FRAN-72: what changed since the last paint — see roster-motion.ts.
  const motionOf = useRosterMotion(
    useMemo(
      () => ({
        attention: new Set(stateNodes.find((n) => n.state === 'attention')?.sessions.map((s) => s.id)),
        unseen: new Set(Object.keys(unseenTurns)),
        sessions: new Set(inScope.map((s) => s.id)),
        trees: new Map([...placement.trees].filter(([id]) => fleets[id]).map(([id, lines]) => [id, lines.map((l) => l.id)])),
      }),
      [stateNodes, unseenTurns, inScope, placement, fleets],
    ),
  );

  // 12b: "project becomes a tag, only shown when more than one project is open"
  // — the repo is no longer a heading, so a row only needs to name it when there
  // is more than one to tell apart.
  const projectsById = useMemo(() => {
    const byId = new Map<string, ReturnType<typeof groupKeyFor>>();
    // An orchestrator's scratch cwd is no project (FR-28) — it must not make the roster look multi-project.
    for (const session of inScope) if (!session.orchestrator) byId.set(session.id, groupKeyFor(session, projects));
    return byId;
  }, [inScope, projects]);
  const manyProjects = useMemo(() => new Set([...projectsById.values()].map((p) => p.label)).size > 1, [projectsById]);

  // A live row's elapsed has to move on its own — nothing else re-renders the
  // roster while a turn is quietly streaming. Ticks only while something is
  // actually busy (useElapsedClock is frozen otherwise).
  const anyBusy = useMemo(() => inScope.some((s) => isBusyStatus(s.status)), [inScope]);
  const clock = useElapsedClock(anyBusy);
  // Frozen while nothing is busy, so read the wall clock at render time instead
  // — the roster still re-renders on every session event, which is exactly the
  // cadence the ages had before there was a clock at all.
  const now = anyBusy ? clock : Date.now();

  const toggleState = (key: string) => {
    setCollapsedStates((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      persistCollapsedStates(next);
      return next;
    });
  };

  const toggleTier = (key: string) => {
    setCollapsedTiers((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      persistCollapsedTiers(next);
      return next;
    });
  };

  const toggleTree = (id: string) => {
    setCollapsedTrees((prev) => {
      const next = toggleCollapsedTree(prev, id, new Set(sessions.filter((s) => s.orchestrator).map((s) => s.id)));
      persistCollapsedTrees(next);
      return next;
    });
  };

  const toggleFold = (id: string) => {
    setOpenedFolds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      persistOpenedFolds(next);
      return next;
    });
  };

  // FRAN-65: a click on the pulse brings its group to the top. A band can have no heading — its only
  // sessions may be a conductor's children — so the conductor's card stands in for it.
  const listRef = useRef<HTMLElement>(null);
  const jumpTo = useCallback((segment: PulseSegment) => {
    const root = listRef.current;
    (root?.querySelector(`[data-band="${segment.band}"]`) ?? root?.querySelector('.conductor'))?.scrollIntoView({ block: 'start' });
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  // Hydration + live session/diff event subscription (FR-2/3/5/6/7, overview feed).
  const fleet = useSessionFleetSync();

  // Clamp keyboard cursor into range on list / selection changes (FR-18), reset
  // to 0 on project-scope change (projects FR-28).
  const [rowCursor, setRowCursor] = useRowCursorClamp(cursorAnchor, visible, activeSessionId, activeProjectId);

  // overview: picking a session while the dashboard — or GitHub, the app bar's
  // other app-scoped destination (app-bar.ts) — is up means "drill into this
  // one", so the main pane leaves it. Any OTHER tab is left alone — moving
  // between sessions while reviewing diffs must not kick you out of DIFF.
  const selectSession = (id: string) => {
    // split-by-4 FR-19: a pick lands in the FOCUSED pane. Assigning a session
    // another pane already holds swaps them — both store actions handle that
    // themselves, so this only has to route.
    if (focusedPaneIndex > 0) assignToFocusedPane(id);
    else setActiveSessionId(id);
    const t = useStore.getState().mainTab;
    if (t === 'overview' || t === 'github' || isCohorteTab(t)) setMainTab('session');
  };

  // FRAN-71: Review plan lands on the Conductor, so unlike a plain pick it leaves DIFF or SHELL too.
  const reviewPlan = (id: string) => {
    selectSession(id);
    setMainTab('session');
  };

  // Enter on the cursored row: a fold opens in place (and keeps the keyboard), a Cohorte orphan opens
  // its feature, anything else is a session — a tree line selects the child it stands for.
  const activateRow = (id: string): boolean => {
    const row = visible.find((r) => r.id === id);
    if (row?.fold) {
      toggleFold(row.fold.id);
      return false;
    }
    if (row?.orphan) openFeature(row.orphan.root, row.orphan.ticket);
    else if (row?.session) selectSession(row.session.id);
    return true;
  };

  // Keyboard handling for pane [1] and the filter input (FR-16/17/20).
  useSidebarKeyboard({
    focusedPane,
    visible,
    rowCursor,
    setRowCursor,
    sidebarFilter,
    setSidebarFilter,
    filterRef,
    newSessionOpen,
    adoptCloudOpen,
    projectsOpen,
    menuOpen: !!menu,
    sessionSettingsOpen,
    activateRow,
    setFocusedPane,
  });

  // Close the context menu on any outside interaction.
  useEffect(() => {
    if (!menu) return;
    // A removal in flight keeps the menu open so its loader stays visible.
    const close = () => setMenu((m) => (m?.removing ? m : null));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  // session-worktree FR-17: kicks off the dirty/unpushed probe when the confirm
  // step opens for a session that has a worktree.
  const startWorktreeCheck = (sessionId: string) => {
    if (sessionIsRetired(useStore.getState().sessions.find((s) => s.id === sessionId))) return;
    setMenu((m) => (m ? { ...m, worktreeChecking: true } : m));
    void sessionWorktreeStatus(sessionId).then((res) => {
      setMenu((m) => {
        if (!m || m.sessionId !== sessionId) return m; // menu moved on
        if (res.ok) return { ...m, worktreeChecking: false, worktreeStatus: res.data };
        if (res.error.code === 'WORKTREE_NOT_FOUND') return { ...m, worktreeChecking: false, worktreeGone: true };
        // FR-20: a git-side status-check failure (e.g. GIT_ERROR/INTERNAL) must not
        // block removing the session — keep the normal confirm UI, just disable the
        // worktree-removal checkbox.
        return { ...m, worktreeChecking: false, worktreeStatusFailed: true };
      });
    });
  };

  // orchestrator FR-25: what removing the fleet's worktrees would lose, asked when the confirm opens.
  const startFleetCheck = (sessionId: string, children: SessionMeta[]) => {
    const trees = children.filter((s) => s.worktree);
    if (trees.length === 0) return;
    setMenu((m) => (m ? { ...m, fleetCheck: { checking: true, worktrees: {} } } : m));
    void Promise.all(trees.map(async (s) => [s.id, childWorktreeOf(await sessionWorktreeStatus(s.id))] as const)).then((found) => {
      setMenu((m) =>
        m?.sessionId === sessionId ? { ...m, fleetCheck: { checking: false, worktrees: Object.fromEntries(found) } } : m,
      );
    });
  };

  const forgetSession = (id: string) => {
    if (useStore.getState().activeSessionId === id) fleet.reassignAfterRemoval(id);
    removeSessionFromCache(id);
    fleet.dropDerived(id); // FR-7
    prunePaletteSession(id);
  };

  // FR-20: a worktree that could not be removed surfaces as a toast, never blocks removing the
  // session. The user already saw the dirty/unpushed warning and ticked the box, so it goes with
  // its uncommitted files; the branch (and any unpushed commits) is kept.
  const doRemove = async (target: MenuState) => {
    const all = useStore.getState().sessions;
    const session = all.find((s) => s.id === target.sessionId);
    if (!session || sessionIsRetired(session)) return;
    setMenu({ ...target, removing: { session, children: fleetChildren(all, session.id) } });
    const res = await sessionRemove(session.id, target.removeWorktree ?? false);
    if (!res.ok) {
      setMenu((m) => (m ? { ...m, removing: undefined, error: res.error } : m));
      return;
    }
    forgetSession(session.id);
    const problems: FleetRemovalProblem[] = res.data.worktreeError ? [{ name: session.name, error: res.data.worktreeError }] : [];
    if (session.orchestrator && target.removeFleet) {
      problems.push(
        ...(await removeFleetChildren(session.id, target.removeFleetWorktrees ?? false, {
          sessions: () => useStore.getState().sessions,
          remove: sessionRemove,
          forget: forgetSession,
        })),
      );
    }
    const message = fleetProblemsMessage(problems);
    if (message) showToast(message, 'error');
    setMenu(null);
  };

  // open-in-vscode FR-11: a spawn, not a mutation (FR-12) — no store update, no
  // event to wait for. Success closes the menu; failure reuses the existing
  // error state.
  const doOpenInEditor = async (sessionId: string, editorId: EditorId) => {
    const res = await sessionOpenInEditor({ sessionId, editorId });
    if (res.ok) {
      setMenu(null);
    } else {
      setMenu((m) => (m && m.sessionId === sessionId ? { ...m, error: res.error } : m));
    }
  };

  // Copy path: acknowledge in place (the item flips to "✓ Path copied") rather
  // than with a toast — the menu is still on screen, so the feedback belongs on
  // the thing that was clicked. A failure DOES toast, since the menu shows the
  // path truncated and there is nothing to fall back to by hand.
  const copyTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimeout.current) clearTimeout(copyTimeout.current); }, []);
  const copyPath = (sessionId: string, path: string) => {
    void navigator.clipboard
      ?.writeText(path)
      .then(() => {
        setMenu((m) => (m && m.sessionId === sessionId ? { ...m, copied: true } : m));
        if (copyTimeout.current) clearTimeout(copyTimeout.current);
        copyTimeout.current = setTimeout(() => {
          setMenu((m) => (m && m.sessionId === sessionId ? { ...m, copied: false } : m));
        }, 1200);
      })
      .catch(() => showToast('Could not copy the path to the clipboard.', 'error'));
  };

  // Both bodies open the same row menu; open-in-vscode FR-10 fetches the editor
  // list on open (memoized in editors.ts — while unresolved the group stays
  // absent, no spinner, no skeleton).
  // Only what is on screen is removed: a pick a filter, a scope change or a collapsed band hides stays
  // out of the plan (and out of the count) until it shows again.
  const livePlan = useMemo(() => {
    const shown = new Set(visible.flatMap((r) => (r.session && picked.has(r.session.id) ? [r.session.id] : [])));
    return bulkRemovalPlan(sessions, shown);
  }, [sessions, picked, visible]);
  const bulkProbe = useRef(0);
  // During a removal the plan is frozen: its sessions leave the store one by one.
  const plan = bulk.removing ?? livePlan;

  const clearPicks = () => {
    setPicked(new Set());
    pickAnchor.current = null;
    bulkProbe.current++;
    setBulk(BULK_IDLE);
  };

  const pickRow = (id: string, mode: PickMode) => {
    if (bulk.removing) return;
    const order = visible.flatMap((r) => (r.session ? [r.session.id] : []));
    setPicked((prev) => nextPicks(prev, id, mode, order, pickAnchor.current));
    if (mode === 'toggle' || pickAnchor.current === null) pickAnchor.current = id;
    setBulk(BULK_IDLE);
  };

  const startBulkConfirm = () => {
    setMenu(null);
    const trees = bulkRemovalSessions(livePlan, true).filter((s) => s.worktree);
    const probe = ++bulkProbe.current;
    setBulk({ ...BULK_IDLE, confirming: true, check: trees.length > 0 ? { checking: true, worktrees: {} } : undefined });
    if (trees.length === 0) return;
    void Promise.all(trees.map(async (s) => [s.id, childWorktreeOf(await sessionWorktreeStatus(s.id))] as const)).then((found) => {
      // A probe from a confirm that was closed and reopened since is stale.
      if (probe !== bulkProbe.current) return;
      setBulk((b) => (b.confirming ? { ...b, check: { checking: false, worktrees: Object.fromEntries(found) } } : b));
    });
  };

  const doBulkRemove = async () => {
    const frozen = livePlan;
    if (frozen.picked.length === 0 || bulk.removing) return;
    setBulk((b) => ({ ...b, removing: frozen }));
    const problems = await removeSessions(
      frozen,
      { withFleet: bulk.withFleet, removeWorktrees: bulk.withWorktrees },
      { sessions: () => useStore.getState().sessions, remove: sessionRemove, forget: forgetSession },
    );
    const message = fleetProblemsMessage(problems);
    if (message) showToast(message, 'error');
    clearPicks();
  };

  // Esc backs out of the bulk confirm, then clears the picks.
  useEffect(() => {
    if (picked.size === 0 || menu || bulk.removing || !focused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || sidebarFilter !== null) return;
      if (bulk.confirming) setBulk(BULK_IDLE);
      else clearPicks();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picked, menu, bulk, sidebarFilter, focused]);

  const openRowMenu = (sessionId: string, x: number, y: number) => {
    setMenu({ sessionId, x, y, confirming: false, error: null, editors: [] });
    void getEditorList().then((editors) => {
      setMenu((m) => (m && m.sessionId === sessionId ? { ...m, editors } : m));
    });
  };

  const menuSession = menu ? (menu.removing?.session ?? sessions.find((s) => s.id === menu.sessionId)) : undefined;

  const ctx: RosterRowContext = {
    home,
    now,
    derived,
    cursorId: focused ? (visible[rowCursor]?.id ?? null) : null,
    activeSessionId,
    // FRAN-64: hued by the project's id; a session with no project takes its folder's name.
    tileOf: (session) => {
      const { projectId, key, label } = projectsById.get(session.id) ?? groupKeyFor(session, projects);
      return { monogram: projectMonogram(label), hue: projectHue(projectId ?? key) };
    },
    tileOfRoot: (root) => {
      const project = projects.find((p) => pathKey(p.root) === pathKey(root));
      const name = project?.name ?? pathLeaf(root);
      return { monogram: projectMonogram(name), hue: projectHue(project?.id ?? `path:${name}`) };
    },
    projectLabelOf: (session) => (manyProjects ? (projectsById.get(session.id)?.label ?? null) : null),
    projectAccountIdOf: (session) => projects.find((p) => p.id === session.projectId)?.defaults.accountId,
    paneOf: (session) => {
      if (panes <= 1) return null;
      const indices = paneIndicesOf({ activeSessionId, mainTab: 'session', extraPanes }, session.id);
      if (indices.length === 0) return null;
      return { label: indices.map(paneBadgeLabel).join('·'), focused: indices.includes(focusedPaneIndex) };
    },
    pulls,
    onSelect: (id, pick) => {
      setFocusedPane('sidebar');
      if (pick) {
        pickRow(id, pick);
        return;
      }
      if (picked.size > 0) clearPicks();
      selectSession(id);
    },
    pickedIds: picked,
    onReviewPlan: reviewPlan,
    // Right-click on one of several picked rows acts on all of them.
    onContext: (id, x, y) => {
      if (picked.size > 1 && picked.has(id)) startBulkConfirm();
      else openRowMenu(id, x, y);
    },
    cohorte,
    placement,
    collapsedTrees,
    paintedTrees,
    onToggleTree: toggleTree,
    ticketNested,
    ticketMode,
    motionOf,
  };

  return (
    <section
      ref={listRef}
      onClick={() => setFocusedPane('sidebar')}
      className={focused ? 'sidebar sidebar--focused' : 'sidebar'}
    >
      {/* header — Figma S2 417:42385: the title with search · adopt · new, the
          fleet pulse, then the project scope control. */}
      <div className="sidebar__header">
        <div className="sidebar__title-row">
          <span
            className={focused ? 'sidebar__title sidebar__title--focused' : 'sidebar__title'}
            // projects FR-27: the count is post-filter — project scope AND '/' query.
            title={`${inScope.length} session${inScope.length === 1 ? '' : 's'} in view`}
          >
            Sessions
          </span>
          <IconButton
            on={sidebarFilter !== null}
            title="Filter sessions · /"
            onClick={() => {
              setSidebarFilter(sidebarFilter === null ? '' : null);
              setFocusedPane('sidebar');
            }}
          >
            <Icon name="search" size={14} />
          </IconButton>
          {/* cloud-sessions FR-14: the adopt action, beside "new session" — the
              rarer of the two starts, so it stays quiet. */}
          <AdoptCloudButton />
          <IconButton title="New session · n" onClick={() => useStore.getState().setNewSessionOpen(true)}>
            <Icon name="plus" size={15} />
          </IconButton>
        </div>
        <FleetPulse segments={pulse} onJump={jumpTo} />
        <ScopeControl />
      </div>

      {/* filter */}
      {sidebarFilter !== null && <FilterInput value={sidebarFilter} onChange={setSidebarFilter} inputRef={filterRef} />}

      <RosterGate
        hydrationError={fleet.hydrationError}
        hydrated={sessionsHydrated}
        onRetry={fleet.retryHydration}
        sessionCount={sessions.length}
        activeProjectId={activeProjectId}
        inProjectCount={inProject.length}
        activeProject={activeProject}
        visibleCount={stateNodes.length + cohorte.orphans.length}
      >
        <StateRosterBody
          nodes={groupedStateNodes}
          collapsed={collapsedStates}
          onToggle={toggleState}
          collapsedTiers={collapsedTiers}
          onToggleTier={toggleTier}
          onToggleFold={toggleFold}
          ctx={ctx}
        />
      </RosterGate>

      {/* footer — the dissolved right column (design 7a), folded onto ONE line
          at 12b: four stacked rows spent ~130px of the pane on two counters that
          usually read '—'. Same four destinations, same keys, one strip. */}
      {/* jira-tickets FR-25: Pick up a ticket — above the strip, which stays (only once Jira is set up). */}
      {plan.picked.length > 0 && (
        <BulkRemoveBar
          count={plan.picked.length}
          confirming={bulk.confirming}
          view={bulkRemovalView(plan, bulk.withFleet, bulk.check)}
          checking={bulk.check?.checking ?? false}
          withFleet={bulk.withFleet}
          withWorktrees={bulk.withWorktrees}
          removing={bulk.removing !== null}
          onStartConfirm={startBulkConfirm}
          onBack={() => {
            bulkProbe.current++;
            setBulk(BULK_IDLE);
          }}
          onClear={clearPicks}
          onToggleFleet={() => setBulk((b) => ({ ...b, withFleet: !b.withFleet }))}
          onToggleWorktrees={() => setBulk((b) => ({ ...b, withWorktrees: !b.withWorktrees }))}
          onRemove={() => void doBulkRemove()}
        />
      )}
      {ticketMode && <PickUpTicket />}
      <div className="sidebar__footer">
        <div className="sidebar__panes">
          <PaneRows />
        </div>
        <IconButton size={24} title="Collapse the sidebar · [" onClick={(event) => {
          // The roster's click handler focuses it, which would reopen it.
          event.stopPropagation();
          useStore.getState().toggleLeftPane();
        }}>
          <Icon name="panel-left" size={14} />
        </IconButton>
      </div>

      {/* context menu */}
      {menu && (
        <SessionContextMenu
          menu={menu}
          readOnly={sessionIsRetired(menuSession)}
          sessionName={menuSession?.name ?? '?'}
          sessionPath={abbreviate(menuSession?.cwd ?? '', home)}
          worktree={menuSession?.worktree ?? null}
          fleet={menu.removing?.children ?? fleetChildren(sessions, menu.sessionId)}
          containerRef={menuRef}
          // split-by-4 FR-18: hidden for a session already in a pane, at
          // All-projects scope, and once the grid is full. It needs no second
          // session in scope — the row it is on IS the session it opens.
          openInNewPaneLabel={panes === 1 ? 'Open in right pane' : 'Open in new pane'}
          onOpenInNewPane={
            // unbound-panes FR-2: the activeProjectId===null clause is deleted —
            // a full grid is the only thing left that hides this entry.
            panes < MAX_PANES &&
            paneIndicesOf({ activeSessionId, mainTab: 'session', extraPanes }, menu.sessionId).length === 0
              ? (sessionId) => {
                  setMenu(null);
                  openInNewPane(sessionId);
                }
              : undefined
          }
          onStartConfirm={() => {
            const target = sessions.find((session) => session.id === menu.sessionId);
            if (sessionIsRetired(target)) return;
            // orchestrator FR-25: its fleet and their worktrees go with it unless unticked.
            setMenu({ ...menu, confirming: true, removeFleet: true, removeFleetWorktrees: true });
            // session-worktree FR-17: probe dirty/unpushed only once the confirm
            // step is actually open, and only for a session that has a worktree.
            if (target?.worktree) startWorktreeCheck(menu.sessionId);
            startFleetCheck(menu.sessionId, fleetChildren(sessions, menu.sessionId));
          }}
          onOpenSettings={() => {
            // session-settings-sheet FR-19: the menu closes, the sheet (rendered
            // by the shell, since ⌘K/⌘, open the same one) takes over.
            setMenu(null);
            useStore.getState().setSessionSettingsId(menu.sessionId);
          }}
          onCopyPath={() => {
            // The RAW cwd, not the `~`-abbreviated one the header renders — what
            // gets pasted has to be a path a shell can actually cd into.
            const cwd = sessions.find((session) => session.id === menu.sessionId)?.cwd;
            if (cwd) copyPath(menu.sessionId, cwd);
          }}
          onCancel={() => setMenu(null)}
          onToggleRemoveWorktree={() => setMenu((m) => (m ? { ...m, removeWorktree: !m.removeWorktree } : m))}
          onToggleRemoveFleet={() => setMenu((m) => (m ? { ...m, removeFleet: !m.removeFleet } : m))}
          onToggleRemoveFleetWorktrees={() => setMenu((m) => (m ? { ...m, removeFleetWorktrees: !m.removeFleetWorktrees } : m))}
          onRemove={() => void doRemove(menu)}
          onOpenInEditor={(editorId) => void doOpenInEditor(menu.sessionId, editorId)}
        />
      )}
    </section>
  );
}

/** The bulk removal's confirm. Fleets and worktrees go along unless unticked; branches are kept. */
interface BulkState {
  confirming: boolean;
  withFleet: boolean;
  withWorktrees: boolean;
  check: FleetCheck | undefined;
  /** The plan being removed, frozen while it runs. */
  removing: BulkRemovalPlan | null;
}
const BULK_IDLE: BulkState = { confirming: false, withFleet: true, withWorktrees: true, check: undefined, removing: null };

/** jira-tickets FR-25 (Figma 64): opens New task on *From a ticket*; the last list's count at the right. */
function PickUpTicket() {
  const scope = listScope(useStore((s) => s.activeProjectId));
  const count = pickUpCountLabel(useJiraStore((s) => s.lastListCounts[scope]));
  return (
    <div className="sidebar__pickup">
      <button
        type="button"
        className="sidebar__pickup-btn"
        title="Pick up a Jira ticket"
        onClick={(event) => {
          event.stopPropagation();
          requestTicketTask();
        }}
      >
        <Icon name="plus" size={13} />
        <span className="sidebar__pickup-label">Pick up a ticket</span>
        {count && <span className="sidebar__pickup-count">{count}</span>}
      </button>
    </div>
  );
}

/**
 * design 7a, re-set as 12b's one-line strip: Agents / MCP / Skills / Flows.
 * Each carries its own count, published by the panel itself (panelCountsStore)
 * and scoped to the FOCUSED session — the panels stay mounted behind the main
 * pane, so the counts stay live whichever tab is open. Agents additionally goes
 * warm while subagents are actually running: the count is the roster size, so
 * the colour is what carries liveness.
 *
 * A count of zero prints NOTHING and dims the label instead of printing a dash:
 * "no skills configured" is a fact about the destination, not a figure, and the
 * strip has no room to say it twice.
 */
function PaneRows() {
  const mainTab = useStore((s) => s.mainTab);
  const setMainTab = useStore((s) => s.setMainTab);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const sessionId = useStore((s) => focusedSessionId(s));
  const counts = useStore((s) => (sessionId ? (s.panelCounts.get(sessionId) ?? EMPTY_PANEL_COUNTS) : EMPTY_PANEL_COUNTS));
  const runningAgents = useStore((s) => (sessionId ? (s.derived.get(sessionId)?.runningAgentCount ?? 0) : 0));
  const profileCount = useStore((s) => s.profiles.length);
  const setProfilesOpen = useStore((s) => s.setProfilesOpen);

  return (
    <>
      {PANE_ROWS.map((row) => {
        const live = row.pane === 'agents' && runningAgents > 0;
        return (
          <div
            key={row.pane}
            className={
              [
                'roster-pane',
                mainTab === row.pane ? 'roster-pane--on' : null,
                !live && counts[row.pane] === 0 ? 'roster-pane--empty' : null,
              ]
                .filter(Boolean)
                .join(' ')
            }
            title={
              live
                ? `${row.label} · ${runningAgents} running · ${row.key}`
                : counts[row.pane] > 0
                  ? `${row.label} · ${counts[row.pane]} · ${row.key}`
                  : `no ${row.label.toLowerCase()} here · ${row.key}`
            }
            onClick={() => {
              setFocusedPane('main');
              setMainTab(mainTab === row.pane ? 'session' : row.pane);
            }}
          >
            <span className="roster-pane__label">{row.label}</span>
            {(live || counts[row.pane] > 0) && (
              <span className={live ? 'roster-pane__count roster-pane__count--live' : 'roster-pane__count'}>
                {live ? runningAgents : counts[row.pane]}
              </span>
            )}
          </div>
        );
      })}
      {/* redesign: session profiles sit on the same strip (the Profiles modal). */}
      <div
        className={profileCount === 0 ? 'roster-pane roster-pane--empty' : 'roster-pane'}
        title={profileCount > 0 ? `Profiles · ${profileCount}` : 'Profiles'}
        onClick={() => setProfilesOpen(true)}
      >
        <span className="roster-pane__label">Profiles</span>
        {profileCount > 0 && <span className="roster-pane__count">{profileCount}</span>}
      </div>
    </>
  );
}
