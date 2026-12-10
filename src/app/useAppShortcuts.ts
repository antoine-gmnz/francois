import { useEffect, useRef } from 'react';
import { dismissPalette, isPaletteOpen, showToast, togglePalette } from '../features/palette/palette';
import { clampPaneIndex, focusedSessionId, focusedTab, paneCount } from '../lib/layoutStore';
import { pendingOrchestratorIds } from '../lib/orchestrator-attention';
import { useOrchestratorStore } from '../lib/orchestratorStore';
import { sessionCapability } from '../lib/runtimeCapability';
import { useDensityStore } from '../lib/densityStore';
import { useStore, type MainTab, type Pane } from '../lib/store';
import { buildShortcutActions } from './appShell';
import { suppressSingleKeyShortcut } from './shortcut-guard';

export interface AppShortcutState {
  newSessionOpen: boolean;
  /** cloud-sessions FR-14: the adopt modal owns the keyboard while it is up. */
  adoptCloudOpen: boolean;
  newAgentOpen: boolean;
  permissionsOpen: boolean;
  projectsOpen: boolean;
  /** multi-account FR-34: the Accounts modal owns a/r/Del/Enter while it is up. */
  accountsOpen: boolean;
  /** session-settings-sheet FR-19: the sheet suppresses the globals like every other modal. */
  sessionSettingsOpen: boolean;
  /** self-update FR-10: the update modal suppresses the globals like every other modal. */
  updateModalOpen: boolean;
  /** extensions FR-56: the Extensions modal suppresses the globals like every other modal. */
  extensionsOpen: boolean;
  setNewSessionOpen: (open: boolean) => void;
  setNewAgentOpen: (open: boolean) => void;
  setFocusedPane: (pane: Pane) => void;
  setMainTab: (tab: MainTab) => void;
}

/**
 * session-settings-sheet FR-19: true when this keydown is the ⌘,/Ctrl+, shortcut
 * — a modified key, so it reaches the focused session from any focus, including
 * the terminal, exactly like ⌘1–⌘9 above.
 */
export function isSessionSettingsShortcut(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key'>): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ',';
}

/**
 * session-settings-sheet FR-19: the session id the ⌘,/Ctrl+, branch should open,
 * or null when a modal/the palette owns the keyboard or no pane has focus.
 * Split out of the capture-phase listener below so it is exercisable without a
 * DOM/component renderer — see useDismiss.test.ts for the same pattern.
 */
export function sessionSettingsShortcutTarget(modalOpen: boolean, paletteOpen: boolean, sessionId: string | null): string | null {
  if (modalOpen || paletteOpen) return null;
  return sessionId;
}

/**
 * app-shell's two global keydown listeners:
 *
 * - a capture-phase listener owning ⌘K/Ctrl+K (togglePalette) and
 *   Escape-while-open (dismiss), so they fire from any focus, including the
 *   terminal (command-palette FR-1/FR-3). No competing listener lives in
 *   command-palette.
 * - a bubble-phase listener for the minimal app-shell global keys: n (new
 *   session), a (new agent), 1-5 (pane focus), d/t/o (toggle diff/shell/
 *   overview ↔ session), w (close the active agent tab), [ / ] (toggle the
 *   side columns) — suppressed while a modal or a text/terminal input is
 *   focused (permission-guardrails FR-29 / projects FR-37).
 */
export function useAppShortcuts(state: AppShortcutState): void {
  const {
    newSessionOpen,
    adoptCloudOpen,
    newAgentOpen,
    permissionsOpen,
    projectsOpen,
    accountsOpen,
    sessionSettingsOpen,
    updateModalOpen,
    extensionsOpen,
    setNewSessionOpen,
    setNewAgentOpen,
    setFocusedPane,
    setMainTab,
  } = state;

  // split-by-4 FR-14: ⌘1–⌘4 and ⌥⇥ must reach the shell from ANY focus — the
  // footer of an unfocused pane literally reads `⌘2 to focus and type`, and the
  // caret is very often inside the focused pane's composer or its terminal. So
  // they live on the capture listener beside ⌘K rather than on the bubble one,
  // which returns early on every modifier.
  const modalOpen =
    newSessionOpen || newAgentOpen || permissionsOpen || projectsOpen || accountsOpen || sessionSettingsOpen || updateModalOpen;
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  useEffect(() => {
    const onKeyCapture = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        e.stopPropagation();
        togglePalette();
      } else if (e.key === 'Escape' && isPaletteOpen()) {
        e.preventDefault();
        e.stopPropagation();
        dismissPalette();
      } else if (modalOpenRef.current || isPaletteOpen()) {
        // FR-14: a modal owns the keyboard — nothing below fires under one.
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        const st = useStore.getState();
        const index = Number(e.key) - 1;
        // A pane that does not exist is a no-op, NOT a swallowed key.
        if (index < paneCount(st) && paneCount(st) > 1) {
          e.preventDefault();
          e.stopPropagation();
          st.setFocusedPaneIndex(index);
        }
      } else if (e.altKey && !e.metaKey && !e.ctrlKey && e.key === 'Tab') {
        const st = useStore.getState();
        if (paneCount(st) > 1) {
          e.preventDefault();
          e.stopPropagation();
          st.focusNextWaitingPane(pendingOrchestratorIds(st.sessions, useOrchestratorStore.getState().fleets));
        }
      } else if (isSessionSettingsShortcut(e)) {
        const st = useStore.getState();
        const sid = sessionSettingsShortcutTarget(modalOpenRef.current, isPaletteOpen(), focusedSessionId(st));
        if (sid) {
          e.preventDefault();
          e.stopPropagation();
          st.setSessionSettingsId(sid);
        }
      }
    };
    window.addEventListener('keydown', onKeyCapture, true);
    return () => window.removeEventListener('keydown', onKeyCapture, true);
  }, []);

  // split-by-4 FR-13/FR-20: `d`/`t`/`o` retarget the FOCUSED pane. While split,
  // only the three PaneTab values are reachable — `o` (overview) becomes a real
  // no-op rather than being clamped into a surprise tab switch.
  const setFocusedPaneTab = (tab: MainTab) => {
    const st = useStore.getState();
    const count = paneCount(st);
    if (count === 1) {
      setMainTab(tab);
      return;
    }
    if (tab !== 'session' && tab !== 'diff' && tab !== 'shell') return;
    // Graphite redesign: grid panes carry the built-in tabs too, so the keys
    // retarget the focused grid pane exactly as they do at two panes.
    st.setPaneTab(clampPaneIndex(st.focusedPaneIndex, count), tab);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      // multiple-shells FR-19: a modifier held means this keydown is one of the
      // SHELL tab's ⌘T/⌘W/⌃⇥/⌃⇧⇥ combos (or any other modified combo), never a
      // plain single-letter global — without this guard `t`'s toggleShellTab
      // would also fire on a bare Cmd+T and immediately leave the tab it just opened.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // permission-guardrails FR-29 / projects FR-37: an open editor suppresses the
      // single-letter globals too, exactly like the other modals.
      if (
        newSessionOpen ||
        adoptCloudOpen ||
        newAgentOpen ||
        permissionsOpen ||
        projectsOpen ||
        accountsOpen ||
        extensionsOpen ||
        sessionSettingsOpen ||
        updateModalOpen ||
        // code-editor FR-14: inputs, contenteditable and the terminal are typing
        // targets, and the Code tab suppresses every single key wherever focus is.
        suppressSingleKeyShortcut(e, { mainTab: useStore.getState().mainTab, target: activeEl })
      )
        return;
      const actions = buildShortcutActions({
        preventDefault: () => e.preventDefault(),
        // split-session FR-7: n/a/d/t/w/c act on the FOCUSED pane. Both getters
        // collapse to activeSessionId/mainTab whenever the app is not split.
        getActiveSessionId: () => focusedSessionId(useStore.getState()),
        getMainTab: () => focusedTab(useStore.getState()),
        getFocusedPane: () => useStore.getState().focusedPane,
        setFocusedPane,
        setMainTab: setFocusedPaneTab,
        setNewSessionOpen,
        setNewAgentOpen,
        closeAgentTab: (agentId) => useStore.getState().closeAgentTab(agentId),
        toggleLeftPane: () => useStore.getState().toggleLeftPane(),
        toggleSessionPanel: () => useStore.getState().toggleSessionPanel(),
        // pi-skills-capabilities FR-4: the same capability the AGENTS tab body
        // and the palette's `new-agent` command read, for the FOCUSED session.
        getSubagentsCapability: () => {
          const st = useStore.getState();
          const sid = focusedSessionId(st);
          const meta = sid ? (st.sessions.find((s) => s.id === sid) ?? null) : null;
          return sessionCapability(meta, 'subagents');
        },
        notifyUnavailable: (reason) => showToast(reason, 'error'),
        toggleDensity: (sessionId) => {
          useDensityStore.getState().toggleSessionDensity(sessionId);
        },
      });
      const action = actions[e.key];
      if (action) action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    newSessionOpen,
    adoptCloudOpen,
    newAgentOpen,
    permissionsOpen,
    projectsOpen,
    accountsOpen,
    sessionSettingsOpen,
    updateModalOpen,
    extensionsOpen,
    setNewSessionOpen,
    setNewAgentOpen,
    setFocusedPane,
    setMainTab,
  ]);
}
