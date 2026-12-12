// cohorte-native-v4 — the contract-typed wrappers bind each logical channel to its
// snake_case Tauri command, payload untouched, and the event stream to
// `francois://cohorte/event`. A drift here is a silent no-op at runtime.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ cmd: string; args: unknown }> = [];
const listens: string[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve({ ok: true, data: null });
  },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (channel: string) => {
    listens.push(channel);
    return Promise.resolve(() => {});
  },
}));

beforeEach(() => {
  calls.length = 0;
  listens.length = 0;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

describe('cohorte channel binding', () => {
  it('maps each logical channel onto its command', async () => {
    const api = await import('./api');
    await api.cohorteDetect({ startDir: '/repo' });
    await api.cohorteRefresh();
    await api.cohorteTickets({ root: '/repo' });
    await api.cohorteHealth({ root: '/repo', sessionId: 's1' });
    await api.cohorteMetrics({ root: '/repo' });
    await api.cohorteAct({ root: '/repo', action: { verb: 'take', ticket: 'T-1' } });
    await api.cohorteOpen({ root: '/repo', ticket: 'T-1', target: 'spec' });
    await api.cohorteConfirmStart({ root: '/repo', decision: { kind: 'merge', ticket: 'T-1' } });
    await api.cohorteConfirmInput({ confirmId: 'c1', text: 'yes' });
    await api.cohorteConfirmCancel({ confirmId: 'c1' });
    expect(calls.map((c) => c.cmd)).toEqual([
      'cohorte_detect',
      'cohorte_refresh',
      'cohorte_tickets',
      'cohorte_health',
      'cohorte_metrics',
      'cohorte_act',
      'cohorte_open',
      'cohorte_confirm_start',
      'cohorte_confirm_input',
      'cohorte_confirm_cancel',
    ]);
    expect(calls[1].args).toEqual({});
    expect(calls[5].args).toEqual({ root: '/repo', action: { verb: 'take', ticket: 'T-1' } });
    expect(calls[6].args).toEqual({ root: '/repo', ticket: 'T-1', target: 'spec' });
    expect(calls[8].args).toEqual({ confirmId: 'c1', text: 'yes' });
  });

  it('subscribes to the cohorte event stream', async () => {
    const api = await import('./api');
    await api.onCohorteEvent(() => {});
    expect(listens).toEqual(['francois://cohorte/event']);
  });
});
