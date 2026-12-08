// orchestrator-session §5 — the six `orchestrator` commands bind to their
// snake_case Tauri names with the contract's payload, untouched; the create
// wrapper carries `orchestrator` through to session_create (FR-25).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ cmd: string; args: unknown }> = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve({ ok: true, data: null });
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

describe('orchestrator channel binding', () => {
  it('maps each logical channel onto its command and payload', async () => {
    const api = await import('./api');
    const limits = { maxParallel: 2, maxSessions: 4, tokenBudget: null };
    const steps = [{ name: 'a', project: 'p1', brief: 'do', dependsOn: [] }];
    await api.orchestratorGet('o1');
    await api.orchestratorDecidePlan({ sessionId: 'o1', planId: 'pl', decision: 'approve', steps });
    await api.orchestratorDecidePlan({ sessionId: 'o1', planId: 'pl', decision: 'deny' });
    await api.orchestratorStartStep('o1', 3);
    await api.orchestratorSetPaused('o1', true);
    await api.orchestratorUpdateLimits('o1', limits);
    await api.orchestratorStopAll('o1');
    expect(calls).toEqual([
      { cmd: 'orchestrator_get', args: { sessionId: 'o1' } },
      { cmd: 'orchestrator_decide_plan', args: { sessionId: 'o1', planId: 'pl', decision: 'approve', steps } },
      { cmd: 'orchestrator_decide_plan', args: { sessionId: 'o1', planId: 'pl', decision: 'deny' } },
      { cmd: 'orchestrator_start_step', args: { sessionId: 'o1', index: 3 } },
      { cmd: 'orchestrator_set_paused', args: { sessionId: 'o1', paused: true } },
      { cmd: 'orchestrator_update_limits', args: { sessionId: 'o1', limits } },
      { cmd: 'orchestrator_stop_all', args: { sessionId: 'o1' } },
    ]);
  });
});
