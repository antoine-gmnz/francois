import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve({ ok: true, data: null }) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

const { useCohorteStore } = await import('../../lib/cohorteStore');
const { awaitConfirmExit } = await import('./useThroughCohorte');

const begin = (confirmId: string) =>
  useCohorteStore.getState().beginConfirm({
    confirmId,
    root: '/orbit',
    ticket: 'orb-412-x',
    decision: { kind: 'cp0', ticket: 'orb-412-x', to: 'backlog' },
    command: 'cohorte ticket move orb-412-x backlog',
    startedAt: 0,
  });

// jira-cohorte-bridge FR-9 step 2: the filing goes on only when cohorte's own PTY exits 0 — i.e.
// after the user typed `yes`. A refusal, a Cancel or the strip going away stops it.
describe('awaitConfirmExit', () => {
  it('resolves ok only on exit 0', async () => {
    begin('c1');
    const p = awaitConfirmExit('/orbit', 'c1');
    useCohorteStore.getState().applyEvent({ type: 'confirm.exited', confirmId: 'c1', exitCode: 0 });
    expect(await p).toEqual({ ok: true });
    useCohorteStore.getState().closeConfirm('/orbit');
  });

  it('a declined confirmation (exit ≠ 0) is a refusal', async () => {
    begin('c2');
    const p = awaitConfirmExit('/orbit', 'c2');
    useCohorteStore.getState().applyEvent({ type: 'confirm.exited', confirmId: 'c2', exitCode: 1 });
    expect(await p).toEqual({ ok: false });
    useCohorteStore.getState().closeConfirm('/orbit');
  });

  it('a strip closed before its PTY exited (Cancel, Esc) is a refusal', async () => {
    begin('c3');
    const p = awaitConfirmExit('/orbit', 'c3');
    useCohorteStore.getState().closeConfirm('/orbit');
    expect(await p).toEqual({ ok: false });
  });
});
