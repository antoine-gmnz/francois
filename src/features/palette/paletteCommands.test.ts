// design 7a: the four palette commands that open the dissolved right-column
// panes (open-agents/mcp/skills/workflows-panel) and their shared
// openPanelTabCommand helper — each opens that pane as a MAIN TAB, with the same
// toggle grammar every other view command here uses, so a second run returns to
// SESSION rather than leaving the row as a one-way door.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaletteContext } from '../../../contract/command-palette';
import type { SessionMeta } from '../../../contract/common';
import { runtimeCapabilities } from '../../../contract/multi-provider-seam';

vi.mock('../../lib/api', () => ({
  agentsKill: vi.fn(),
  sessionCompact: vi.fn(),
  sessionModels: vi.fn(() => Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: 'n/a' } })),
  sessionSwitchModel: vi.fn(),
  skillsRun: vi.fn(() => Promise.resolve({ ok: true, data: null })),
  lspStatus: vi.fn(() => Promise.resolve({ ok: true, data: [] })),
  lspTrust: vi.fn(() => Promise.resolve({ ok: true, data: [] })),
  lspStart: vi.fn(() => Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: 'n/a' } })),
  lspStop: vi.fn(() => Promise.resolve({ ok: true, data: null })),
}));

function mockStorage(seed: Record<string, string> = {}): { store: Record<string, string> } {
  const state = { store: { ...seed } };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in state.store ? state.store[k] : null),
    setItem: (k: string, v: string) => {
      state.store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete state.store[k];
    },
    clear: () => {
      state.store = {};
    },
  });
  return state;
}

const ctx: PaletteContext = { activeSessionId: null, runningAgentCount: 0 };

/** Fresh module graph per test: paletteCommands' `registered` guard and palette.ts's
 * module-level registry are both idempotent-once, so a stale import would leak
 * registrations (and stale store state) across tests. */
async function freshModules() {
  vi.resetModules();
  const storeMod = await import('../../lib/store');
  const notifStoreMod = await import('../../lib/notificationsStore');
  const paletteMod = await import('./palette');
  const commandsMod = await import('./paletteCommands');
  commandsMod.registerBuiltinCommands();
  const byId = (id: string) => {
    const cmd = paletteMod.paletteCommands().find((c) => c.id === id);
    if (!cmd) throw new Error(`command '${id}' not registered`);
    return cmd;
  };
  return { useStore: storeMod.useStore, useNotificationsStore: notifStoreMod.useNotificationsStore, paletteCommands: paletteMod.paletteCommands, byId };
}

describe('panel-tab palette commands (design 7a)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers one command per dissolved pane, named after the pane itself', async () => {
    const { byId } = await freshModules();
    expect(byId('open-agents-panel').name).toBe('Agents');
    expect(byId('open-mcp-panel').name).toBe('MCP servers');
    expect(byId('open-skills-panel').name).toBe('Skills');
    expect(byId('open-workflows-panel').name).toBe('Workflows');
  });

  it('no longer registers the right-column toggles it replaced', async () => {
    const { paletteCommands } = await freshModules();
    const ids = paletteCommands().map((c) => c.id);
    expect(ids).not.toContain('toggle-side-panels');
    expect(ids).not.toContain('toggle-agents-panel');
    expect(ids).not.toContain('toggle-mcp-panel');
    expect(ids).not.toContain('toggle-skills-panel');
  });

  it('hint names the pane hotkey, and flips once that tab is the one on screen', async () => {
    const { useStore, byId } = await freshModules();
    expect(byId('open-agents-panel').hint?.()).toBe('open panel · 3');
    expect(byId('open-mcp-panel').hint?.()).toBe('open panel · 4');
    expect(byId('open-skills-panel').hint?.()).toBe('open panel · 5');
    expect(byId('open-workflows-panel').hint?.()).toBe('open panel · 6');

    useStore.getState().setMainTab('skills');
    expect(byId('open-skills-panel').hint?.()).toBe('back to session · 5');
    expect(byId('open-agents-panel').hint?.()).toBe('open panel · 3');
  });

  it('running the command opens that pane as the main tab and focuses the pane', async () => {
    const { useStore, byId } = await freshModules();
    byId('open-mcp-panel').run(ctx);
    expect(useStore.getState().mainTab).toBe('mcp');
    expect(useStore.getState().focusedPane).toBe('main');
  });

  it('running it again returns to SESSION rather than re-opening the same tab', async () => {
    const { useStore, byId } = await freshModules();
    byId('open-workflows-panel').run(ctx);
    expect(useStore.getState().mainTab).toBe('workflows');
    byId('open-workflows-panel').run(ctx);
    expect(useStore.getState().mainTab).toBe('session');
  });

  it('switching between two panel commands never lands on SESSION', async () => {
    const { useStore, byId } = await freshModules();
    byId('open-agents-panel').run(ctx);
    byId('open-skills-panel').run(ctx);
    expect(useStore.getState().mainTab).toBe('skills');
  });

  it('keeps Claude rules unavailable for Codex even when native approval replies are live', async () => {
    const { useStore, byId } = await freshModules();
    const active = { ...ctx, activeSessionId: 'native' };
    const meta = { id: 'native', agentRuntime: 'codex', runtimeGeneration: 'connected', effectiveCapabilities: { ...runtimeCapabilities('codex'), permissions: { available: true } } } as SessionMeta;
    useStore.getState().setSessions([meta]);
    useStore.getState().setActiveSessionId(meta.id);
    const command = byId('manage-permissions');
    expect(command.enabled?.(active)).toBe(false);
    command.run(active);
    expect(useStore.getState().permissionsOpen).toBe(false);
    expect(command.hint?.()).toContain('Claude Code');
    useStore.getState().setSessions([{ ...meta, agentRuntime: 'claude-code' }]);
    expect(command.enabled?.(active)).toBe(true);
    command.run(active);
    expect(useStore.getState().permissionsOpen).toBe(true);
  });
});

describe('adopt cloud session (cloud-sessions FR-14)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers the command next to New session, and never says "Remote Control"', async () => {
    const { byId, paletteCommands } = await freshModules();
    const cmd = byId('adopt-cloud-session');
    expect(cmd.name).toBe('Adopt cloud session');
    // §7 #4: the CLI's auth errors say "Remote Control"; this feature's UI never does.
    expect(`${cmd.name} ${cmd.hint?.() ?? ''}`).not.toMatch(/remote control/i);
    const ids = paletteCommands().map((c) => c.id);
    expect(ids.indexOf('adopt-cloud-session')).toBe(ids.indexOf('new-session') + 1);
  });

  it('needs no session — a cloud session is adopted INTO the fleet, from empty', async () => {
    const { byId } = await freshModules();
    expect(byId('adopt-cloud-session').enabled?.(ctx) ?? true).toBe(true);
  });

  it('running it opens the modal the pane [1] action opens', async () => {
    const { useStore, byId } = await freshModules();
    byId('adopt-cloud-session').run(ctx);
    expect(useStore.getState().adoptCloudOpen).toBe(true);
  });
});

describe('notifications palette toggles (FR-18)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers the two commands with the design brief names, blocking class first', async () => {
    const { byId, paletteCommands } = await freshModules();
    const attention = byId('toggle-notify-attention');
    const turnDone = byId('toggle-notify-turn-done');
    expect(attention.name).toBe('Notifications: approvals & questions');
    expect(turnDone.name).toBe('Notifications: turn finished');

    const ids = paletteCommands().map((c) => c.id);
    expect(ids.indexOf('toggle-notify-attention')).toBeLessThan(ids.indexOf('toggle-notify-turn-done'));
  });

  it('hint reads "on"/"off" from the live toggle, defaulting to on', async () => {
    const { byId } = await freshModules();
    expect(byId('toggle-notify-attention').hint?.()).toBe('on');
    expect(byId('toggle-notify-turn-done').hint?.()).toBe('on');
  });

  it('running a row flips only that class', async () => {
    const { byId, useNotificationsStore } = await freshModules();

    byId('toggle-notify-turn-done').run(ctx);
    expect(useNotificationsStore.getState().enabled).toEqual({ attention: true, turnDone: false });
    expect(byId('toggle-notify-turn-done').hint?.()).toBe('off');
    expect(byId('toggle-notify-attention').hint?.()).toBe('on');

    byId('toggle-notify-turn-done').run(ctx);
    expect(useNotificationsStore.getState().enabled.turnDone).toBe(true);
  });
});

describe('audio-cues palette toggle (FR-12)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers "Sound: audio cues" directly after the two notification commands', async () => {
    const { byId, paletteCommands } = await freshModules();
    const sound = byId('toggle-sound');
    expect(sound.name).toBe('Sound: audio cues');

    const ids = paletteCommands().map((c) => c.id);
    expect(ids.indexOf('toggle-notify-turn-done')).toBeLessThan(ids.indexOf('toggle-sound'));
  });

  it('hint reads "on"/"off" from the live toggle, defaulting to on', async () => {
    const { byId } = await freshModules();
    expect(byId('toggle-sound').hint?.()).toBe('on');
  });

  it('running the row flips the master toggle without touching the notification classes', async () => {
    const { byId, useNotificationsStore } = await freshModules();

    byId('toggle-sound').run(ctx);
    expect(useNotificationsStore.getState().soundEnabled).toBe(false);
    expect(useNotificationsStore.getState().enabled).toEqual({ attention: true, turnDone: true });
    expect(byId('toggle-sound').hint?.()).toBe('off');

    byId('toggle-sound').run(ctx);
    expect(useNotificationsStore.getState().soundEnabled).toBe(true);
  });
});

describe('run-skill palette command (pr-142 §6, frontend half)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses retired Pi skill execution even with a saved true capability', async () => {
    const { useStore, byId } = await freshModules();
    const { setPaletteSkills } = await import('./paletteData');
    const api = await import('../../lib/api');
    useStore.setState({
      activeSessionId: 's1',
      sessions: [{ id: 's1', status: 'idle', agentRuntime: 'pi', effectiveCapabilities: { skills: { available: true } } } as SessionMeta],
    });
    setPaletteSkills('s1', [
      { name: 'deploy', description: 'repo skill', installed: true, invocation: '/skill:deploy' },
      { name: 'deploy', description: 'user command', installed: true, invocation: '/deploy' },
    ]);

    const step = byId('run-skill').run({ activeSessionId: 's1', runningAgentCount: 0 });
    expect(step).toBeUndefined();
    expect(api.skillsRun).not.toHaveBeenCalled();
  });
});


it('excludes retired profiles and rejects stale profile creation picks', async () => {
  mockStorage();
  const { useStore, byId } = await freshModules();
  const retired = { id: 'pi', kind: 'pi', name: 'Saved Pi', createdAt: 0, updatedAt: 0, settings: {} } as import('../../../contract/session-profiles').SessionProfile;
  const legacy = { ...retired, id: 'legacy', kind: 'legacy', name: 'Claude' } as import('../../../contract/session-profiles').SessionProfile;
  useStore.setState({ profiles: [retired], pendingNewSessionProfileId: null, newSessionOpen: false });
  const command = byId('new-session-with-profile');
  expect(command.enabled?.(ctx)).toBe(false);
  useStore.setState({ profiles: [retired, legacy] });
  const step = await command.run(ctx);
  expect(step).toBeDefined();
  if (!step) throw new Error('Expected profile selection');
  expect(step.items.map(item => item.id)).toEqual(['legacy']);
  step.onPick('pi');
  expect(useStore.getState().newSessionOpen).toBe(false);
  useStore.setState({ profiles: [retired] });
  step.onPick('legacy');
  expect(useStore.getState().pendingNewSessionProfileId).toBeNull();
  useStore.setState({ profiles: [legacy] });
  step.onPick('legacy');
  expect(useStore.getState().pendingNewSessionProfileId).toBe('legacy');
  expect(useStore.getState().newSessionOpen).toBe(true);
  vi.unstubAllGlobals();
});

describe('Code: Toggle inline blame (code-editor-workspace FR-7)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('flips the persisted inline-blame toggle, default on', async () => {
    const { byId } = await freshModules();
    const { useBlameStore, INLINE_BLAME_KEY } = await import('../code/blame');
    const cmd = byId('code-toggle-inline-blame');
    expect(cmd.name).toBe('Code: Toggle inline blame');
    expect(cmd.hint?.()).toBe('on');
    cmd.run(ctx);
    expect(useBlameStore.getState().enabled).toBe(false);
    expect(cmd.hint?.()).toBe('off');
    expect(localStorage.getItem(INLINE_BLAME_KEY)).toBe('0');
  });
});

describe('Code: language server commands (code-editor-lsp FR-15)', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function setup() {
    const mods = await freshModules();
    const api = await import('../../lib/api');
    const { useCodeStore } = await import('../code/codeStore');
    const { useLspStore } = await import('../code/lspStore');
    return { ...mods, api, useCodeStore, useLspStore };
  }
  const root = { kind: 'project' as const, projectId: 'p1' };
  const status = (state: 'ready' | 'untrusted') => ({
    root,
    language: 'rust' as const,
    state,
    server: 'rust-analyzer',
    version: null,
    program: null,
    installHint: null,
    error: null,
    rootUri: 'file:///w',
  });

  it('allow and revoke trust the shown root; both are off without a root', async () => {
    const { byId, api, useCodeStore } = await setup();
    const allow = byId('code-lsp-allow');
    const revoke = byId('code-lsp-revoke');
    expect(allow.name).toBe('Code: Allow language servers for this root');
    expect(revoke.name).toBe('Code: Revoke language servers for this root');
    expect(allow.enabled?.(ctx)).toBe(false);
    useCodeStore.getState().setRoot(root);
    expect(allow.enabled?.(ctx)).toBe(true);
    allow.run(ctx);
    revoke.run(ctx);
    expect(api.lspTrust).toHaveBeenCalledWith({ root, trusted: true });
    expect(api.lspTrust).toHaveBeenCalledWith({ root, trusted: false });
  });

  it('restart applies to the active file’s server once the root is trusted', async () => {
    const { byId, api, useCodeStore, useLspStore } = await setup();
    const restart = byId('code-lsp-restart');
    expect(restart.name).toBe('Code: Restart language server');
    useCodeStore.getState().setRoot(root);
    useCodeStore.setState({ tabsByRootKey: { 'project:p1': { tabs: [], active: 'src/main.rs', mru: [] } } });
    useLspStore.getState().setStatuses('project:p1', [status('untrusted')]);
    expect(restart.enabled?.(ctx)).toBe(false);
    useLspStore.getState().setStatuses('project:p1', [status('ready')]);
    expect(restart.enabled?.(ctx)).toBe(true);
    restart.run(ctx);
    await vi.waitFor(() => expect(api.lspStart).toHaveBeenCalledWith({ root, language: 'rust' }));
    expect(api.lspStop).toHaveBeenCalledWith({ root, language: 'rust' });
  });
});

// FRAN-62 (TC-14): the palette twin of `v`.
describe('toggle-density palette command', () => {
  beforeEach(() => {
    mockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('flips the active session density, persisted per session, and the hint follows', async () => {
    const { useStore, byId } = await freshModules();
    const { useDensityStore, resolveDensity } = await import('../../lib/densityStore');
    useStore.setState({ activeSessionId: 's1' });
    const cmd = byId('toggle-density');
    expect(cmd.hint?.()).toBe('now Focus');
    expect(cmd.enabled?.({ ...ctx, activeSessionId: 's1' })).toBe(true);

    cmd.run({ ...ctx, activeSessionId: 's1' });
    expect(resolveDensity(useDensityStore.getState(), 's1')).toBe('detailed');
    expect(resolveDensity(useDensityStore.getState(), 's2')).toBe('focus');
    expect(cmd.hint?.()).toBe('now Detailed');
  });

  it('is disabled with no session', async () => {
    const { byId } = await freshModules();
    expect(byId('toggle-density').enabled?.(ctx)).toBe(false);
  });
});

describe('Pick up a ticket (jira-tickets FR-25, JI-6)', () => {
  it('is offered only once Jira is set up, and opens New task on From a ticket', async () => {
    mockStorage();
    const { useStore, byId } = await freshModules();
    const { useJiraStore } = await import('../../lib/jiraStore');
    const { takeTicketTaskRequest } = await import('../jira/ticket-task-request');
    const command = byId('jira-pick-up-ticket');
    useJiraStore.setState({ settings: null, connections: null, lastListCounts: {} });
    expect(command.enabled?.(ctx)).toBe(false);
    useJiraStore.setState({
      settings: {
        enabled: true,
        mappings: [{ jiraProjectKey: 'ORB', projectId: 'p1' }],
        jql: 'x',
        branchTemplate: '{type}/{key}-{slug}',
        sessionNameTemplate: '{slug}',
        criteriaSource: { kind: 'section', heading: 'Acceptance criteria' },
        writes: { startTransition: true, startStatus: null, handBackTransition: true, handBackStatus: null, handBackComment: true, worklog: false },
      },
      lastListCounts: { '*': 6, p2: 2 },
    });
    expect(command.enabled?.(ctx)).toBe(true);
    expect(command.hint?.()).toBe('6 for you');
    useStore.setState({ activeProjectId: 'p2' });
    expect(command.hint?.()).toBe('2 for you');
    useStore.setState({ newSessionOpen: false });
    await command.run(ctx);
    expect(useStore.getState().newSessionOpen).toBe(true);
    expect(takeTicketTaskRequest()).toEqual({});
  });
});
