// FRAN-91 — the demo fleets show every case of the two mocks: 60c (435:45767) and 60d (439:46659).

import { describe, expect, it } from 'vitest';
import { fleetCards } from '../lib/fleet-cards';
import { orchestratorAgents, orchestratorClocks, orchestratorDemoState, orchestratorSessions, orchestratorSignals, ORCH_RELEASE } from './orchestrator-fixtures';
import { largeDiff, ORCH_LARGE } from './orchestrator-large-fixture';

const state = orchestratorDemoState();
const cards = (id: string) => fleetCards(state.fleets.get(id), orchestratorSessions());
const kinds = (id: string) => cards(id).map((c) => c.ask ?? c.kind);

describe('the demo fleets', () => {
  it('60c: two running, one with subagents and one on Codex, an approval, one done, one queued on two', () => {
    expect(kinds(ORCH_RELEASE)).toEqual(['active', 'approval', 'done', 'active', 'queued']);
    const [first, , , codex, queued] = cards(ORCH_RELEASE);
    expect(orchestratorAgents().map((a) => a.sessionId)).toEqual([first.child?.id, first.child?.id]);
    expect(codex.child?.agentRuntime).toBe('codex');
    expect(queued.step.afterKeys).toHaveLength(2);
  });

  it('60d: twelve steps, an approval, a question, one that did not start, six done, one queued', () => {
    const all = cards(ORCH_LARGE);
    expect(kinds(ORCH_LARGE)).toEqual(['done', 'done', 'done', 'done', 'active', 'approval', 'question', 'active', 'failed', 'done', 'done', 'queued']);
    expect(all[8].child).toBeNull();
    const done = all.filter((c) => c.kind === 'done').map((c) => largeDiff(c.child!.id));
    expect(done.reduce((n, d) => n + (d?.totalAdd ?? 0), 0)).toBe(312);
    expect(done.reduce((n, d) => n + (d?.totalDel ?? 0), 0)).toBe(88);
    expect(done).toContain(null); // one diff is not known
  });

  it('dates every turn and wait, and gives every ask its text', () => {
    const { running, waiting } = orchestratorClocks();
    const dated = new Set([...running, ...waiting].map(([id]) => id));
    const open = [...cards(ORCH_RELEASE), ...cards(ORCH_LARGE)].filter((c) => c.kind === 'active' || c.kind === 'needsYou');
    for (const c of open) expect(dated.has(c.child!.id)).toBe(true);
    const asked = orchestratorSignals(state).filter((e) => e.type === 'permission.asked' || e.type === 'question.asked');
    expect(asked).toHaveLength(3);
  });
});

describe('the demo epic (jira-epic-cohorte, Figma 74)', () => {
  it('shows merged, ready to merge, running, framing, queued on a merge, failed, a CP0 and a failed fetch', async () => {
    const { ORCH_EPIC, epicFeatures } = await import('./orchestrator-epic-fixture');
    const { DEMO_COHORTE_ROOT } = await import('./cohorte-fixtures');
    const roots = { [DEMO_COHORTE_ROOT]: { features: epicFeatures() } };
    const all = fleetCards(state.fleets.get(ORCH_EPIC), orchestratorSessions(), roots);
    expect(all.map((c) => c.ask ?? c.kind)).toEqual(['done', 'approval', 'active', 'active', 'queued', 'failed', 'approval', 'queued']);
    expect(all[1].child?.parentId).toBeUndefined(); // an adopted host
  });
});
