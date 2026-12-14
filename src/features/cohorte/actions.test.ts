// cohorte-native-v4 — the imperative layer against a mocked core: one `cohorte_act`
// per relayed verb (§9), the confirmation lifecycle (FR-14/FR-32) and the slash
// launcher's first message (FR-37).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  cohorteAct: vi.fn(),
  cohorteOpen: vi.fn(),
  cohorteConfirmStart: vi.fn(),
  cohorteConfirmCancel: vi.fn(),
  sessionCreate: vi.fn(),
}));
const sendPrompt = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve({ ok: true, data: null }) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), ...api }));
vi.mock('../../lib/send-prompt', () => ({ sendPrompt }));

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useStore } from '../../lib/store';
import { closeConfirm, launchSlash, openFile, runControl, runRelay, startConfirm, runTicketRun } from './actions';
import { featureState, ticket, ticketRun } from './cohorte.testutil';
import { atOrUnder, focusedIdleSession, runItem } from './menu-run';
import { MENU_ITEMS } from './actions-menu';

const ROOT = '/repo/orbit';
const get = () => useCohorteStore.getState();
const reset = () =>
  useCohorteStore.setState({ detections: {}, roots: {}, drafts: {}, busy: {}, confirms: {}, pendingConfirm: {}, dismissed: {}, pausePending: {}, menu: null });

beforeEach(() => {
  vi.clearAllMocks();
  api.cohorteConfirmCancel.mockResolvedValue({ ok: true, data: null });
  reset();
});

describe('openFile (cohorte-lisible-front FR-16/FR-18)', () => {
  it('asks the core for the file by ticket, never by path', async () => {
    api.cohorteOpen.mockResolvedValue({ ok: true, data: null });
    expect(await openFile(ROOT, 'T-42', 'spec')).toBeNull();
    expect(api.cohorteOpen).toHaveBeenCalledWith({ root: ROOT, ticket: 'T-42', target: 'spec' });
  });

  it('says what could not open, and why', async () => {
    api.cohorteOpen.mockResolvedValue({ ok: false, error: { code: 'EDITOR_NOT_FOUND', message: 'no supported IDE is installed' } });
    expect(await openFile(ROOT, 'T-42', 'log')).toBe('Could not open the log: no supported IDE is installed');
    api.cohorteOpen.mockRejectedValue(new Error('gone'));
    expect(await openFile(ROOT, 'T-42', 'spec')).toBe('Could not open the spec: the core did not answer');
  });
});

describe('runRelay', () => {
  it('runs exactly one cohorte_act with the action and the session, then applies the result', async () => {
    const next: CohorteFeatureState = featureState({ code: 'none' });
    api.cohorteAct.mockResolvedValue({ ok: true, data: { exitCode: 0, feature: next, ticket: ticket({ title: 'x' }) } });
    get().setDraft(`${ROOT}\u0000T-42`, 'my reply');
    const err = await runRelay(ROOT, 'T-42', { verb: 'lead', ticket: 'T-42', note: 'my reply' }, 's1');
    expect(err).toBeNull();
    expect(api.cohorteAct).toHaveBeenCalledTimes(1);
    expect(api.cohorteAct).toHaveBeenCalledWith({ root: ROOT, sessionId: 's1', action: { verb: 'lead', ticket: 'T-42', note: 'my reply' } });
    expect(get().roots[ROOT].features['T-42'].waiting.code).toBe('none');
    expect(get().roots[ROOT].tickets[0].title).toBe('x');
    expect(get().drafts).toEqual({}); // the reply was sent
    expect(get().busy).toEqual({});
  });

  it('words a driven-elsewhere failure and keeps the draft', async () => {
    api.cohorteAct.mockResolvedValue({ ok: false, error: { code: 'COHORTE_DRIVEN_ELSEWHERE', message: 'm', detail: { by: 'ui', pid: 812 } } });
    get().setDraft(`${ROOT}\u0000T-42`, 'keep me');
    expect(await runRelay(ROOT, 'T-42', { verb: 'autopilot', ticket: 'T-42' })).toMatch(/another app \(pid 812\)/);
    expect(get().drafts[`${ROOT}\u0000T-42`]).toBe('keep me');
    expect(get().busy).toEqual({});
  });

  it('ignores a second call while one runs for the same ticket', async () => {
    let release!: (v: unknown) => void;
    api.cohorteAct.mockReturnValue(new Promise((r) => (release = r)));
    const first = runRelay(ROOT, 'T-42', { verb: 'take', ticket: 'T-42' });
    expect(await runRelay(ROOT, 'T-42', { verb: 'take', ticket: 'T-42' })).toBeNull();
    release({ ok: true, data: { exitCode: 0, feature: null, ticket: null } });
    await first;
    expect(api.cohorteAct).toHaveBeenCalledTimes(1);
  });
});

describe('runControl (cohorte-drive-control)', () => {
  const key = `${ROOT}\u0000T-42`;
  const running = featureState({ code: 'none', word: 'autopilot' }, { phase: 'autopilot' }, { controls: true });
  const reply = (action: 'pause' | 'cancel' | 'resume', state: 'requested' | 'applied' | 'withdrawn', feature = running) =>
    ({ ok: true, data: { exitCode: 0, feature, ticket: null, control: { action, state } } });

  it('relays exactly one control action with no note, and remembers a requested pause', async () => {
    api.cohorteAct.mockResolvedValue(reply('pause', 'requested'));
    expect(await runControl(ROOT, 'T-42', 'pause', 's1')).toBeNull();
    expect(api.cohorteAct).toHaveBeenCalledTimes(1);
    expect(api.cohorteAct).toHaveBeenCalledWith({ root: ROOT, sessionId: 's1', action: { verb: 'control', ticket: 'T-42', op: 'pause' } });
    expect(get().pausePending[key]).toBe(true);
    expect(get().busy).toEqual({});
  });

  it('a withdrawn resume forgets the pending pause', async () => {
    get().setPausePending(ROOT, 'T-42', true);
    api.cohorteAct.mockResolvedValue(reply('resume', 'withdrawn'));
    expect(await runControl(ROOT, 'T-42', 'resume')).toBeNull();
    expect(get().pausePending).toEqual({});
  });

  it('an applied cancel lands the feature at CP2 and leaves nothing pending', async () => {
    get().setPausePending(ROOT, 'T-42', true);
    const cp2 = featureState({ code: 'checkpoint', word: 'cp2' }, { phase: 'cp2', checkpoint: { kind: 'cp2', reason: 'cancelled', openedAt: 'x' } }, { controls: true });
    api.cohorteAct.mockResolvedValue(reply('cancel', 'applied', cp2));
    expect(await runControl(ROOT, 'T-42', 'cancel')).toBeNull();
    expect(get().roots[ROOT].features['T-42'].waiting.code).toBe('checkpoint');
    expect(get().pausePending).toEqual({});
  });

  it('shows Cohorte\'s own refusal inline and keeps the pending state as it was', async () => {
    get().setPausePending(ROOT, 'T-42', true);
    api.cohorteAct.mockResolvedValue({ ok: false, error: { code: 'COHORTE_CLI_FAILED', message: 'export-csv is not running the autopilot (it is at CP2) — nothing to pause' } });
    expect(await runControl(ROOT, 'T-42', 'resume')).toMatch(/not running the autopilot/);
    expect(get().pausePending[key]).toBe(true);
    expect(get().busy).toEqual({});
  });

  it('ignores a second control while one runs for the same ticket', async () => {
    let release!: (v: unknown) => void;
    api.cohorteAct.mockReturnValue(new Promise((r) => (release = r)));
    const first = runControl(ROOT, 'T-42', 'cancel');
    expect(await runControl(ROOT, 'T-42', 'pause')).toBeNull();
    release(reply('cancel', 'applied'));
    await first;
    expect(api.cohorteAct).toHaveBeenCalledTimes(1);
  });
});

describe('confirmation lifecycle', () => {
  const decision = { kind: 'merge', ticket: 'T-42' } as const;

  it('opens one strip per root and sends nothing to the PTY', async () => {
    api.cohorteConfirmStart.mockResolvedValue({ ok: true, data: { confirmId: 'c1', command: 'cohorte merge T-42' } });
    expect(await startConfirm(ROOT, decision, 's1')).toBeNull();
    expect(api.cohorteConfirmStart).toHaveBeenCalledWith({ root: ROOT, sessionId: 's1', decision });
    expect(get().confirms[ROOT]).toMatchObject({ confirmId: 'c1', ticket: 'T-42', submitted: false });
  });

  it('a second "…" for the same ticket focuses the open strip; another ticket is told to finish first', async () => {
    api.cohorteConfirmStart.mockResolvedValue({ ok: true, data: { confirmId: 'c1', command: 'x' } });
    await startConfirm(ROOT, decision);
    expect(await startConfirm(ROOT, decision)).toBeNull();
    const busy = await startConfirm(ROOT, { kind: 'merge', ticket: 'T-43' });
    expect(busy?.code).toBe('COHORTE_CONFIRM_BUSY');
    expect(api.cohorteConfirmStart).toHaveBeenCalledTimes(1);
  });

  it('a finished confirmation never locks the root: the next one replaces it', async () => {
    api.cohorteConfirmStart.mockResolvedValueOnce({ ok: true, data: { confirmId: 'c1', command: 'x' } }).mockResolvedValueOnce({ ok: true, data: { confirmId: 'c2', command: 'y' } });
    await startConfirm(ROOT, decision);
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c1', exitCode: 0 });
    expect(await startConfirm(ROOT, { kind: 'merge', ticket: 'T-43' })).toBeNull();
    expect(get().confirms[ROOT].confirmId).toBe('c2');
  });

  it('applies output and exit events that arrived before the start result, once it resolves', async () => {
    let resolve!: (v: unknown) => void;
    api.cohorteConfirmStart.mockReturnValue(new Promise((r) => (resolve = r)));
    const started = startConfirm(ROOT, decision);
    // Cohorte refuses immediately: its output and exit land before the start call returns.
    get().applyEvent({ type: 'confirm.output', confirmId: 'c9', chunk: 'nothing to merge\n' });
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c9', exitCode: 2 });
    expect(get().confirms).toEqual({});
    resolve({ ok: true, data: { confirmId: 'c9', command: 'cohorte merge T-42' } });
    expect(await started).toBeNull();
    expect(get().confirms[ROOT]).toMatchObject({ confirmId: 'c9', output: 'nothing to merge\n', exitCode: 2 });
    expect(get().pendingConfirm).toEqual({});
  });

  it('surfaces a refused start', async () => {
    api.cohorteConfirmStart.mockResolvedValue({ ok: false, error: { code: 'PTY_ERROR', message: 'no pty' } });
    expect(await startConfirm(ROOT, decision)).toMatchObject({ code: 'PTY_ERROR' });
    expect(get().confirms).toEqual({});
  });

  it('closing a live strip kills the PTY; closing a finished one does not', async () => {
    api.cohorteConfirmStart.mockResolvedValue({ ok: true, data: { confirmId: 'c1', command: 'x' } });
    await startConfirm(ROOT, decision);
    closeConfirm(ROOT);
    expect(api.cohorteConfirmCancel).toHaveBeenCalledWith({ confirmId: 'c1' });
    expect(get().confirms).toEqual({});

    api.cohorteConfirmCancel.mockClear();
    api.cohorteConfirmStart.mockResolvedValue({ ok: true, data: { confirmId: 'c2', command: 'x' } });
    await startConfirm(ROOT, decision);
    get().applyEvent({ type: 'confirm.exited', confirmId: 'c2', exitCode: 1 });
    closeConfirm(ROOT);
    expect(api.cohorteConfirmCancel).not.toHaveBeenCalled();
  });
});

describe('the slash launcher (FR-37)', () => {
  it('starts a session in the folder and sends the command as its first message', async () => {
    api.sessionCreate.mockResolvedValue({ ok: true, data: { id: 'new1' } });
    sendPrompt.mockResolvedValue(true);
    expect(await launchSlash(ROOT, '/cohorte-ticket', { projectId: 'p1', accountId: 'acct' })).toBe(true);
    expect(api.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({ cwd: ROOT, projectId: 'p1', accountId: 'acct' }));
    expect(sendPrompt).toHaveBeenCalledWith('new1', '/cohorte-ticket');
  });

  it('every menu item sends exactly its command (ticket items with the picked id)', async () => {
    api.sessionCreate.mockResolvedValue({ ok: true, data: { id: 'n' } });
    sendPrompt.mockResolvedValue(true);
    for (const item of MENU_ITEMS) {
      sendPrompt.mockClear();
      await runItem(item, ROOT, { ticket: item.needsTicket ? 'T-42' : undefined });
      expect(sendPrompt).toHaveBeenCalledWith('n', item.needsTicket ? `${item.slash} T-42` : item.slash);
    }
  });

  it('refuses a ticket item with no ticket, and sends nothing', async () => {
    expect(await runItem(MENU_ITEMS.find((i) => i.id === 'plan')!, ROOT)).toBe(false);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(api.sessionCreate).not.toHaveBeenCalled();
  });

  it('Alt sends into the focused idle session of the project instead of a new one', async () => {
    useStore.setState({ sessions: [{ id: 'idle1', cwd: `${ROOT}/sub`, status: 'idle' } as never], lastFocusedSessionId: 'idle1' });
    sendPrompt.mockResolvedValue(true);
    await runItem(MENU_ITEMS[0], ROOT, { alt: true });
    expect(api.sessionCreate).not.toHaveBeenCalled();
    expect(sendPrompt).toHaveBeenCalledWith('idle1', '/cohorte-ticket');
    useStore.setState({ sessions: [], lastFocusedSessionId: null });
  });
});

describe('focusedIdleSession', () => {
  const focus = (cwd: string) =>
    useStore.setState({ sessions: [{ id: 'f1', cwd, status: 'idle' } as never], lastFocusedSessionId: 'f1' });

  it('matches the folder itself and anything under it', () => {
    focus('/work/app');
    expect(focusedIdleSession('/work/app')?.id).toBe('f1');
    focus('/work/app/sub');
    expect(focusedIdleSession('/work/app/')?.id).toBe('f1');
  });

  it('does not match a sibling folder that shares the prefix', () => {
    focus('/work/app2');
    expect(focusedIdleSession('/work/app')).toBeNull();
  });

  it('compares Windows paths case- and separator-insensitively', () => {
    focus('c:/Work/App/sub');
    expect(focusedIdleSession('C:\\work\\app')?.id).toBe('f1');
    useStore.setState({ sessions: [], lastFocusedSessionId: null });
  });
});

describe('atOrUnder', () => {
  it('is containment, not a string prefix', () => {
    expect(atOrUnder('/work/app', '/work/app')).toBe(true);
    expect(atOrUnder('/work/app/x', '/work/app')).toBe(true);
    expect(atOrUnder('/work/app2', '/work/app')).toBe(false);
    expect(atOrUnder('/work', '/work/app')).toBe(false);
  });
});

describe('runTicketRun (cohorte-run)', () => {
  it('one cohorte_act; a control’s run replaces the one shown', async () => {
    get().applyEvent({ type: 'runs.changed', root: ROOT, runs: [ticketRun()] });
    const after = ticketRun({ running: false, state: 'waiting' });
    api.cohorteAct.mockResolvedValue({ ok: true, data: { exitCode: 0, feature: null, ticket: null, run: after, applied: [{ ticket: 'a', state: 'requested' }] } });
    expect(await runTicketRun(ROOT, 'billing', { verb: 'run-control', key: 'billing', op: 'pause' })).toBeNull();
    expect(api.cohorteAct).toHaveBeenCalledWith({ root: ROOT, action: { verb: 'run-control', key: 'billing', op: 'pause' } });
    expect(get().roots[ROOT].runs).toEqual([after]);
    expect(get().busy).toEqual({});
  });

  it('says it when a control reached nothing, and shows Cohorte’s own refusal', async () => {
    api.cohorteAct.mockResolvedValue({ ok: true, data: { exitCode: 0, feature: null, ticket: null, applied: [] } });
    expect(await runTicketRun(ROOT, 'billing', { verb: 'run-control', key: 'billing', op: 'cancel' })).toMatch(/no ticket of this run is in the autopilot/);
    api.cohorteAct.mockResolvedValue({ ok: false, error: { code: 'COHORTE_CLI_FAILED', message: 'these tickets depend on each other in a loop: a → b → a' } });
    expect(await runTicketRun(ROOT, 'billing', { verb: 'run', tickets: ['billing'], parallel: 2 })).toMatch(/in a loop/);
  });
});
