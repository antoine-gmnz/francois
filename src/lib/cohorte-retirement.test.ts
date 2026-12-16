// The v3 built-in Cohorte integration was retired (specs/_decisions.md, 2026-11-17)
// and cohorte-native-v4 re-added a NATIVE one over the Cohorte CLI. Older builds
// persisted state shaped for the v3 surface — `cohorte:<runId>` tabs, the
// `francois.cohorte.*` prefs, a `cohorte` Settings page that no longer meant this
// — and loading it must never strand a pane or a panel on something that does not
// exist. What v4 owns again: the `cohorte` session-panel tab (shown only in a
// detected project), the `cohorte` Settings page and `cohorte:<absolute root>
// [/<ticket>]` main tabs. The francois-plugin-cohorte EXTENSION (`ext:cohorte`) is
// retired (2026-12-07); an installed copy is an ordinary extension, removed by hand.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runtimeCapabilities } from '../../contract/multi-provider-seam';
import { isAppScopedTab, mainPaneBranch } from '../app/appShell';
import { resolveSection } from '../app/session-panel/resolve-section';
import { isProjectPage, resolveSettingsPage, type SettingsPage } from '../app/settings/settings-nav';
import { parseCohorteTab } from '../features/cohorte/tab';
import type { MainTab } from './agentTabStore';
import { clampToPaneTab, parseSplitState, SPLIT_STORAGE_KEY } from './layoutStore';
import { parseSessionPanelTab, SESSION_PANEL_TABS } from './sessionPanelStore';

const STALE_PREFS = {
  'francois.cohorte.showPanelTab': '1',
  'francois.cohorte.gatesInNeedsYou': '1',
  'francois.cohorte.groupSessionsUnderRun': '1',
  'francois.cohorte.notifyOnGate': '1',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('stale v3 Cohorte window state falls back to the defaults', () => {
  it('a persisted `cohorte` panel tab is honoured only where the section is offered', () => {
    expect(SESSION_PANEL_TABS).toContain('cohorte');
    expect(parseSessionPanelTab('cohorte')).toBe('cohorte');
    // a session outside a detected project is not offered the section: Changes shows instead
    const offered = [{ id: 'changes' }, { id: 'activity' }];
    expect(resolveSection(offered, 'cohorte')?.id).toBe('changes');
    expect(resolveSection([...offered, { id: 'cohorte' }], 'cohorte')?.id).toBe('cohorte');
  });

  it('a persisted split pane on a `cohorte:<runId>` tab loads on SESSION', () => {
    const raw = JSON.stringify({ extraPanes: [{ kind: 'session', sessionId: 's1', tab: 'cohorte:run_x' }], focusedPaneIndex: 1 });
    expect(parseSplitState(raw).extraPanes).toEqual([{ kind: 'session', sessionId: 's1', tab: 'session' }]);
    const stale = 'cohorte:run_x' as MainTab;
    expect(clampToPaneTab(stale)).toBe('session');
    expect(mainPaneBranch(stale)).not.toBe('cohorte');
    expect(parseCohorteTab(stale, ['/repo/orbit'])).toBeNull();
  });

  it('a v4 `cohorte:<root>` tab is its own branch and is never a pane tab', () => {
    const tab = 'cohorte:/repo/orbit/T-42' as MainTab;
    expect(mainPaneBranch(tab)).toBe('cohorte');
    expect(clampToPaneTab(tab)).toBe('session');
    // project-level: the whole workspace, so it stays reachable while panes are split
    expect(isAppScopedTab(tab)).toBe(true);
    expect(isAppScopedTab('cohorte:run_x' as MainTab)).toBe(false);
    expect(parseCohorteTab(tab, ['/repo/orbit'])).toEqual({ root: '/repo/orbit', ticket: 'T-42' });
  });

  it('`cohorte` is a project Settings page again; an unknown lingering page resolves to General', () => {
    expect(isProjectPage('cohorte')).toBe(true);
    const projects = { projectsOpen: true, accountsOpen: false };
    expect(resolveSettingsPage(projects, projects, 'cohorte')).toBe('cohorte');
    const stale = 'cohorte-gates' as SettingsPage;
    expect(isProjectPage(stale)).toBe(false);
    expect(resolveSettingsPage(projects, projects, stale)).toBe('general');
  });

  it('boots the store on defaults from an older build’s storage, v3 prefs ignored', async () => {
    const stored: Record<string, string> = {
      ...STALE_PREFS,
      'francois.sessionPanelTab': 'cohorte-run',
      [SPLIT_STORAGE_KEY]: JSON.stringify({ extraPanes: [{ sessionId: 's1', tab: 'cohorte:run_x' }], focusedPaneIndex: 0 }),
    };
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k in stored ? stored[k] : null),
      setItem: (k: string, v: string) => {
        stored[k] = v;
      },
      removeItem: (k: string) => {
        delete stored[k];
      },
    });
    const { useStore } = await import('./store');
    const s = useStore.getState();
    expect(s.sessionPanelTab).toBe('changes');
    expect(s.extraPanes).toEqual([{ kind: 'session', sessionId: 's1', tab: 'session' }]);
    expect(s.mainTab.startsWith('cohorte:')).toBe(false);
    // Cohorte state lives in its own store, never on the app store.
    expect(Object.keys(s).filter((k) => /cohorte/i.test(k))).toEqual([]);
  });
});

describe('only the native Cohorte surface exists', () => {
  it('exports the v4 wrappers and none of the retired v3 verbs', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    const api = await import('./api');
    const names = Object.keys(api).filter((name) => /cohorte/i.test(name));
    expect(names).toEqual(
      expect.arrayContaining(['cohorteDetect', 'cohorteTickets', 'cohorteAct', 'cohorteConfirmStart', 'cohorteConfirmInput', 'cohorteConfirmCancel', 'onCohorteEvent']),
    );
    for (const retired of ['cohorteApprove', 'cohorteDeny', 'cohorteSendToFix', 'cohortePause', 'cohorteResume', 'cohorteCancel', 'cohorteInit', 'cohorteDoctor', 'cohortePolicy', 'cohorteGetRun', 'cohorteRunLog', 'cohorteAnswer']) {
      expect(names).not.toContain(retired);
    }
  });

  it('no runtime capability points at the Cohorte integration', () => {
    for (const runtime of ['claude-code', 'francois', 'codex', 'grok', 'pi'] as const) {
      for (const cap of Object.values(runtimeCapabilities(runtime))) expect(cap.reason ?? '').not.toMatch(/cohorte/i);
    }
  });
});
