// session-panel store slice: the right-hand session panel of the redesign
// ("Graphite & Signal", Figma "Session panel" 130:378) — whether it is open and
// which of its tabs is showing. Both are window chrome, so both persist to
// localStorage. `]` and the session header's panel toggle flip it; picking a tab
// always opens it. The panel's CONTENT registry lives in src/app/session-panel/.

import type { StateCreator } from 'zustand';
import type { SessionId, SessionMeta } from '../../contract/common';
import { focusedSessionId } from './layoutStore';
import type { AppState } from './store';

/**
 * The panel's tabs, in the design's order. `ticket` (jira-tickets FR-29b) leads and shows only for
 * a session working a Jira ticket; `cohorte` (cohorte-native-v4 FR-30) trails and shows only in a
 * detected project.
 */
export const SESSION_PANEL_TABS = ['ticket', 'changes', 'plan', 'activity', 'context', 'cohorte'] as const;
export type SessionPanelTab = (typeof SESSION_PANEL_TABS)[number];

const OPEN_KEY = 'francois.sessionPanel';
const TAB_KEY = 'francois.sessionPanelTab';

/** Open unless the stored flag is exactly '0'. */
export function parseSessionPanelOpen(raw: string | null): boolean {
  return raw !== '0';
}

export function parseSessionPanelTab(raw: string | null): SessionPanelTab {
  return (SESSION_PANEL_TABS as readonly string[]).includes(raw ?? '') ? (raw as SessionPanelTab) : 'changes';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** orchestrator design brief §Responsive: below this window width an orchestrator's panel stays closed. */
export const ORCHESTRATOR_PANEL_MIN_WIDTH = 1120;

/**
 * orchestrator FR-26: whether the panel is open for `session`. An orchestrator
 * defaults to CLOSED (its Fleet takes the room) without touching the global,
 * persisted preference every other session reads; once toggled on an
 * orchestrator, its own memory-only override wins for the rest of the run —
 * except below ORCHESTRATOR_PANEL_MIN_WIDTH of window, where an orchestrator's
 * panel stays closed whatever was chosen (design brief §Responsive: the
 * Conductor + Fleet need the room). `windowWidth` omitted = wide.
 */
export function sessionPanelOpenFor(
  globalOpen: boolean,
  overrides: Readonly<Record<SessionId, boolean>>,
  session: Pick<SessionMeta, 'id' | 'orchestrator'> | null | undefined,
  windowWidth: number = Number.POSITIVE_INFINITY,
): boolean {
  if (!session) return globalOpen;
  if (session.orchestrator && windowWidth < ORCHESTRATOR_PANEL_MIN_WIDTH) return false;
  const own = overrides[session.id];
  if (own !== undefined) return own;
  return session.orchestrator ? false : globalOpen;
}

/** The focused pane's session — the one the panel shows (App's `paneSessionId`). */
function panelSession(s: AppState): SessionMeta | null {
  const id = focusedSessionId(s);
  return id === null ? null : (s.sessions.find((x) => x.id === id) ?? null);
}

/** The panel's effective open state for the focused pane's session — every reader goes through this (`useSessionPanelOpen` passes the window width). */
export function selectSessionPanelOpen(s: AppState, windowWidth?: number): boolean {
  return sessionPanelOpenFor(s.showSessionPanel, s.sessionPanelOverrides, panelSession(s), windowWidth);
}

export interface SessionPanelSlice {
  /** The GLOBAL, persisted preference. Read `selectSessionPanelOpen`, not this. */
  showSessionPanel: boolean;
  /** orchestrator FR-26: per-orchestrator open state, memory only (never persisted). */
  sessionPanelOverrides: Readonly<Record<SessionId, boolean>>;
  sessionPanelTab: SessionPanelTab;
  toggleSessionPanel: () => void;
  setShowSessionPanel: (open: boolean) => void;
  /** Switch tab — and open the panel if it was closed. */
  setSessionPanelTab: (tab: SessionPanelTab) => void;
}

/** Sets the open state for the focused session: an orchestrator's override, else the persisted global. */
function openPatch(s: AppState, open: boolean): Partial<AppState> {
  const session = panelSession(s);
  if (session?.orchestrator) return { sessionPanelOverrides: { ...s.sessionPanelOverrides, [session.id]: open } };
  write(OPEN_KEY, open ? '1' : '0');
  return { showSessionPanel: open };
}

export const createSessionPanelSlice: StateCreator<AppState, [], [], SessionPanelSlice> = (set) => ({
  showSessionPanel: parseSessionPanelOpen(read(OPEN_KEY)),
  sessionPanelOverrides: {},
  sessionPanelTab: parseSessionPanelTab(read(TAB_KEY)),
  toggleSessionPanel: () => set((s) => openPatch(s, !selectSessionPanelOpen(s))),
  setShowSessionPanel: (open) => set((s) => openPatch(s, open)),
  setSessionPanelTab: (tab) => {
    write(TAB_KEY, tab);
    set((s) => ({ sessionPanelTab: tab, ...openPatch(s, true) }));
  },
});
