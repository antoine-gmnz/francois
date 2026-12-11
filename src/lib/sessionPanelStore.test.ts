// The right-hand session panel (redesign "Graphite & Signal", Figma "Session
// panel" 130:378): whether it is open and which tab it shows, both persisted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSessionPanelOpen, parseSessionPanelTab, SESSION_PANEL_TABS } from './sessionPanelStore';

function mockStorage(): { store: Record<string, string> } {
  const state = { store: {} as Record<string, string> };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in state.store ? state.store[k] : null),
    setItem: (k: string, v: string) => {
      state.store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete state.store[k];
    },
  });
  return state;
}

async function freshStore() {
  vi.resetModules();
  const mod = await import('./store');
  return mod.useStore;
}

describe('session panel parsers', () => {
  it('open defaults to true; only an exact "0" closes it', () => {
    expect(parseSessionPanelOpen(null)).toBe(true);
    expect(parseSessionPanelOpen('1')).toBe(true);
    expect(parseSessionPanelOpen('0')).toBe(false);
    expect(parseSessionPanelOpen('garbage')).toBe(true);
  });

  it('tab defaults to changes; unknown values degrade to it', () => {
    expect(parseSessionPanelTab(null)).toBe('changes');
    expect(parseSessionPanelTab('activity')).toBe('activity');
    expect(parseSessionPanelTab('nope')).toBe('changes');
  });

  it('lists the design tabs in order', () => {
    expect(SESSION_PANEL_TABS).toEqual(['ticket', 'changes', 'plan', 'activity', 'context', 'cohorte']);
  });
});

describe('session panel slice', () => {
  let storage: { store: Record<string, string> };
  beforeEach(() => {
    storage = mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts open on the changes tab', async () => {
    const useStore = await freshStore();
    expect(useStore.getState().showSessionPanel).toBe(true);
    expect(useStore.getState().sessionPanelTab).toBe('changes');
  });

  it('hydrates from storage', async () => {
    storage.store['francois.sessionPanel'] = '0';
    storage.store['francois.sessionPanelTab'] = 'context';
    const useStore = await freshStore();
    expect(useStore.getState().showSessionPanel).toBe(false);
    expect(useStore.getState().sessionPanelTab).toBe('context');
  });

  it('toggleSessionPanel flips and persists', async () => {
    const useStore = await freshStore();
    useStore.getState().toggleSessionPanel();
    expect(useStore.getState().showSessionPanel).toBe(false);
    expect(storage.store['francois.sessionPanel']).toBe('0');
    useStore.getState().toggleSessionPanel();
    expect(storage.store['francois.sessionPanel']).toBe('1');
  });

  it('setSessionPanelTab switches, persists, and opens a closed panel', async () => {
    const useStore = await freshStore();
    useStore.getState().setShowSessionPanel(false);
    useStore.getState().setSessionPanelTab('activity');
    expect(useStore.getState().sessionPanelTab).toBe('activity');
    expect(useStore.getState().showSessionPanel).toBe(true);
    expect(storage.store['francois.sessionPanelTab']).toBe('activity');
  });
});

// orchestrator FR-26: the panel defaults to closed for an orchestrator session —
// a per-session, memory-only override that never touches the persisted flag.
describe('session panel per orchestrator session', () => {
  let storage: { store: Record<string, string> };
  beforeEach(() => {
    storage = mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const meta = (id: string, orchestrator: boolean) =>
    ({ id, ...(orchestrator ? { orchestrator: { scope: [] } } : {}) }) as unknown as import('../../contract/common').SessionMeta;

  async function withSessions(active: string) {
    const useStore = await freshStore();
    useStore.setState({ sessions: [meta('plain', false), meta('orch', true)], activeSessionId: active });
    return useStore;
  }

  it('sessionPanelOpenFor: global for a plain session, closed by default for an orchestrator, override wins', async () => {
    const { sessionPanelOpenFor } = await import('./sessionPanelStore');
    expect(sessionPanelOpenFor(true, {}, meta('plain', false))).toBe(true);
    expect(sessionPanelOpenFor(true, {}, meta('orch', true))).toBe(false);
    expect(sessionPanelOpenFor(false, { orch: true }, meta('orch', true))).toBe(true);
    expect(sessionPanelOpenFor(true, {}, null)).toBe(true);
  });

  it('below 1120px of window an orchestrator’s panel stays closed, override or not; a plain session is unaffected', async () => {
    const { sessionPanelOpenFor, ORCHESTRATOR_PANEL_MIN_WIDTH } = await import('./sessionPanelStore');
    expect(ORCHESTRATOR_PANEL_MIN_WIDTH).toBe(1120);
    expect(sessionPanelOpenFor(false, { orch: true }, meta('orch', true), 1119)).toBe(false);
    expect(sessionPanelOpenFor(false, { orch: true }, meta('orch', true), 1120)).toBe(true);
    expect(sessionPanelOpenFor(true, {}, meta('plain', false), 700)).toBe(true);
  });

  it('reads closed on an orchestrator while the global preference stays open', async () => {
    const useStore = await withSessions('orch');
    const { selectSessionPanelOpen } = await import('./sessionPanelStore');
    expect(useStore.getState().showSessionPanel).toBe(true);
    expect(selectSessionPanelOpen(useStore.getState())).toBe(false);
    useStore.setState({ activeSessionId: 'plain' });
    expect(selectSessionPanelOpen(useStore.getState())).toBe(true);
  });

  it('toggling on an orchestrator opens it for that session only and never writes storage', async () => {
    const useStore = await withSessions('orch');
    const { selectSessionPanelOpen } = await import('./sessionPanelStore');
    useStore.getState().toggleSessionPanel();
    expect(selectSessionPanelOpen(useStore.getState())).toBe(true);
    expect(storage.store['francois.sessionPanel']).toBeUndefined();
    expect(useStore.getState().showSessionPanel).toBe(true);
    useStore.getState().setShowSessionPanel(false);
    expect(selectSessionPanelOpen(useStore.getState())).toBe(false);
    expect(storage.store['francois.sessionPanel']).toBeUndefined();
    expect(useStore.getState().showSessionPanel).toBe(true);
  });

  it('picking a tab on an orchestrator opens its panel without persisting the open flag', async () => {
    const useStore = await withSessions('orch');
    const { selectSessionPanelOpen } = await import('./sessionPanelStore');
    useStore.getState().setSessionPanelTab('context');
    expect(selectSessionPanelOpen(useStore.getState())).toBe(true);
    expect(storage.store['francois.sessionPanel']).toBeUndefined();
    expect(storage.store['francois.sessionPanelTab']).toBe('context');
  });

  it('a plain session keeps the global, persisted behaviour', async () => {
    const useStore = await withSessions('plain');
    useStore.getState().toggleSessionPanel();
    expect(useStore.getState().showSessionPanel).toBe(false);
    expect(storage.store['francois.sessionPanel']).toBe('0');
  });
});
