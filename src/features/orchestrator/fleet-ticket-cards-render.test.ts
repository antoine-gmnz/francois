// jira-epic-cohorte FR-41 – FR-43a, brief §74 — an epic's fleet: a card for every cohorte phase, every
// waiting code and every hold, with the answers the fleet keeps and the confirmation lock of 74c.

import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { CohorteFeatureState, CohorteWaitingCode } from '../../../contract/cohorte-native-v4';
import type { FleetState, FleetStep, TicketHold } from '../../../contract/orchestrator';
import { useCohorteStore, type CohorteConfirm, type CohorteRootState } from '../../lib/cohorteStore';
import { fleetCards } from '../../lib/fleet-cards';
import { WAITING_ASK } from '../../lib/fleet-ticket';
import { epicFleet, ROOT, ticketStep } from '../../lib/fleet-ticket.testutil';
import { featureState } from '../cohorte/cohorte.testutil';
import { queuedWait } from './fleet-card-view';
import { FleetCardTicketActive, FleetCardTicketDone, FleetCardTicketFailed, FleetCardTicketQueued } from './FleetCardTicket';
import { FleetCardTicketAsk } from './FleetCardTicketAsk';

const ID = 'orb-401-x';

// A static render reads a store's server snapshot — its initial state — so the test writes there too.
const initial = useCohorteStore.getInitialState();
function set(part: Partial<ReturnType<typeof useCohorteStore.getState>>) {
  useCohorteStore.setState(part);
  Object.assign(initial, part);
}

function seed(...states: CohorteFeatureState[]) {
  const features = Object.fromEntries(states.map((s) => [s.feature.ticketId, s]));
  set({ roots: { [ROOT]: { features, tickets: [], health: null, metrics: null, pollError: null, loaded: true } as unknown as CohorteRootState } });
}

const feat = (waiting: Partial<CohorteFeatureState['waiting']>, over: Partial<CohorteFeatureState['feature']> = {}) =>
  featureState(waiting, { id: ID, ticketId: ID, ...over });

const COMPONENT = {
  active: FleetCardTicketActive,
  needsYou: FleetCardTicketAsk,
  done: FleetCardTicketDone,
  failed: FleetCardTicketFailed,
  queued: FleetCardTicketQueued,
};

function render(fleet: FleetState, key = 'r1:1'): { html: string; kind: string; buttons: string[] } {
  const roots = useCohorteStore.getState().roots;
  const card = fleetCards(fleet, [], roots).find((c) => c.key === key)!;
  const props = { card, fleet, deps: queuedWait(card.step, fleet, []).deps };
  const html = renderToStaticMarkup(createElement(COMPONENT[card.kind] as FunctionComponent<typeof props>, props));
  const buttons = [...html.matchAll(/<button[^>]*>(?:<svg.*?<\/svg>)?([^<]*)/g)].map((m) => m[1]);
  return { html, kind: card.kind, buttons };
}

const one = (step: FleetStep, over: Partial<FleetState['meters']> = {}, paused = false) => epicFleet([step], over, paused);

afterEach(() => set({ roots: {}, confirms: {} }));

describe('a card for every cohorte phase', () => {
  const PHASES = ['provisioning', 'framing', 'freezing', 'autopilot', 'building', 'checkpoint', 'pr', 'merging', 'closing', 'done', 'failed', 'abandoned', 'something-new'];
  it.each(PHASES)('%s', (phase) => {
    seed(feat({}, { phase }));
    const { html, kind } = render(one(ticketStep(1, 'active', { name: 'backoff-cap' })));
    expect(kind).toBe('active');
    expect(html).toContain('ORB-401 · backoff-cap');
    expect(html).toMatch(/cohorte · /);
  });
});

describe('a card for every waiting code', () => {
  it.each(Object.keys(WAITING_ASK) as CohorteWaitingCode[])('%s', (code) => {
    seed(feat({ code, word: code === 'checkpoint' ? 'cp3' : code, reason: 'Something to say.' }, { phase: code === 'lead' ? 'framing' : 'autopilot' }));
    const { html, kind } = render(one(ticketStep(1, 'active')));
    expect(kind).toBe(WAITING_ASK[code] ? 'needsYou' : 'active');
    expect(html).toContain('ORB-401');
    if (WAITING_ASK[code]) expect(html).toContain('fleet-ticket-ask');
  });
});

describe('needs you keeps only the answers that move the ticket on (74a)', () => {
  it('CP2: Continue and Correct, an empty required note, no Reframe nor Abandon', () => {
    seed(feat({ code: 'question', word: 'question', reason: 'Which library?' }, { phase: 'autopilot', checkpoint: { kind: 'cp2', reason: null, openedAt: 'x' } }));
    const { html, buttons } = render(one(ticketStep(1, 'active')));
    expect(html).toContain('asks you a question');
    expect(buttons).toEqual(expect.arrayContaining(['Correct', 'Continue', 'Open']));
    expect(buttons).not.toContain('Reframe…');
    expect(buttons).not.toContain('Abandon…');
    expect(html).toMatch(/<textarea[^>]*placeholder="Your note — required"[^>]*><\/textarea>/);
  });

  it('CP1 has no Abandon; CP3 ships; merge says its PR', () => {
    seed(feat({ code: 'checkpoint', word: 'cp1' }, { phase: 'freezing', checkpoint: { kind: 'cp1', reason: null, openedAt: 'x' } }));
    expect(render(one(ticketStep(1, 'active'))).buttons).not.toContain('Abandon…');
    seed(feat({ code: 'checkpoint', word: 'cp3' }, { phase: 'autopilot', checkpoint: { kind: 'cp3', reason: null, openedAt: 'x' } }));
    const cp3 = render(one(ticketStep(1, 'active')));
    expect(cp3.html).toContain('is ready to ship');
    expect(cp3.buttons).toContain('Approve and ship…');
    expect(cp3.buttons).not.toContain('Abandon…');
    seed(feat({ code: 'person', word: 'merging' }, { phase: 'merging', pullRequest: { number: 236, url: 'u', state: 'OPEN', checks: null } }));
    const next = ticketStep(2, 'queued', { key: 'ORB-417', after: [1] });
    const merge = render(epicFleet([ticketStep(1, 'active'), next]));
    expect(merge.html).toContain('is ready to merge');
    expect(merge.html).toContain('PR #236 · ORB-417 starts once it is merged');
    expect(merge.buttons).toContain('Merge…');
  });

  it('CP0 alone: Move to backlog…, and Open goes to the Tickets list', () => {
    const step = ticketStep(1, 'queued', { cohorte: { hold: 'cp0' } });
    const { html, kind, buttons } = render(one(step, { active: 0 }));
    expect(kind).toBe('needsYou');
    expect(html).toContain('waits for your yes');
    expect(html).toContain('Checkpoint 0 · the ticket');
    expect(buttons).toEqual(['Open', 'Move to backlog…']);
  });
});

describe('one confirmation per project (74c, FR-40)', () => {
  const open = (ticket: string): CohorteConfirm => ({ confirmId: 'c', root: ROOT, ticket, decision: { kind: 'merge', ticket }, command: '', output: '', exitCode: null, startedAt: 0, submitted: false } as CohorteConfirm);
  const other = ticketStep(2, 'active', { key: 'ORB-398' });

  it('disables only the buttons that ask for a yes, and says whose strip is open', () => {
    seed(feat({ code: 'person', word: 'merging' }, { phase: 'merging' }));
    set({ confirms: { [ROOT]: open('orb-398-x') } });
    const { html } = render(epicFleet([ticketStep(1, 'active'), other]));
    expect(html).toMatch(/is-disabled" disabled="">.*Merge…/);
    expect(html).toContain('A confirmation for ORB-398 is still open — finish or cancel it first.');
    expect(html).toContain('Go to it');
  });

  it('leaves Reply, Approve, Correct and Continue alone', () => {
    seed(feat({ code: 'lead', word: 'lead', reason: 'Which one?' }, { phase: 'framing' }));
    set({ confirms: { [ROOT]: open('orb-398-x') } });
    const { html } = render(epicFleet([ticketStep(1, 'active'), other]));
    expect(html).not.toContain('still open');
  });

  it('does not concern another project', () => {
    seed(feat({ code: 'person', word: 'merging' }, { phase: 'merging' }));
    set({ confirms: { '/repo/other': { ...open('orb-398-x'), root: '/repo/other' } } });
    expect(render(epicFleet([ticketStep(1, 'active'), other])).html).not.toContain('still open');
  });
});

describe('a queued card for every hold (74b)', () => {
  const HOLDS: Record<TicketHold, [string, string]> = {
    cp0: ['Waits for your yes (CP0).', 'Move to backlog…'],
    notFiled: ['Not filed in cohorte: Jira did not answer.', 'Try again'],
    fetchFailed: ['Not taken: git fetch origin failed, Jira did not answer. It would start from an old main.', 'Try again'],
    cohorteUnavailable: ['Held: cohorte cannot say this ticket can start.', 'Try again'],
    cohorteMissing: ["Held: not in cohorte&#x27;s list.", 'Try again'],
    takeFailed: ['Not taken: cohorte answered &quot;Jira did not answer.&quot;.', 'Try again'],
  };
  it.each(Object.entries(HOLDS) as [TicketHold, [string, string]][])('%s', (hold, [text, action]) => {
    const running = ticketStep(9, 'active');
    const step = ticketStep(1, 'queued', { after: [9], cohorte: { hold, holdError: { code: 'X', message: 'Jira did not answer.' } as never } });
    const { html, kind, buttons } = render(epicFleet([step, running]));
    expect(kind).toBe('queued');
    expect(html).toContain(text);
    expect(buttons).toContain(action);
  });

  it('a dependency that failed, the pause, the cost limit, no slot: Start now', () => {
    const failed = ticketStep(9, 'failed', { key: 'ORB-398' });
    const blocked = ticketStep(1, 'queued', { after: [9] });
    expect(render(epicFleet([blocked, failed])).html).toContain('Won&#x27;t start on its own: ORB-398 did not finish');
    const free = ticketStep(1, 'queued');
    expect(render(one(free, {}, true)).html).toContain('Held: fleet paused');
    expect(render(one(free, { costUsd: 40.1, costBudgetUsd: 40 })).html).toContain('Held: cost limit reached, $40.10 of $40');
    const full = render(one(free, { active: 2, maxParallel: 2 }));
    expect(full.html).toContain('Waits for a free slot');
    expect(full.buttons).toContain('Start now');
  });

  it('names each dependency by its key', () => {
    const dep = ticketStep(9, 'active', { key: 'ORB-398' });
    expect(render(epicFleet([ticketStep(1, 'queued', { after: [9] }), dep])).html).toMatch(/fleet-wait__dep" title="ORB-398"/);
  });
});

describe('failed and merged', () => {
  it('Retry on a feature at phase failed; none when abandoned or rejected', () => {
    seed(feat({ code: 'error' }, { phase: 'failed', error: 'npm test failed' }));
    const failed = render(one(ticketStep(1, 'failed', { cohorte: { phase: 'failed' } })));
    expect(failed.html).toContain('npm test failed');
    expect(failed.buttons).toEqual(['Drop', 'Open', 'Retry']);
    seed(feat({}, { phase: 'abandoned' }));
    const gone = render(one(ticketStep(1, 'failed')));
    expect(gone.html).toContain('Abandoned in cohorte, its branch is kept');
    expect(gone.buttons).toEqual(['Drop', 'Open']);
    set({ roots: {} });
    expect(render(one(ticketStep(1, 'failed', { cohorte: { status: 'rejected' } }))).buttons).toEqual(['Drop', 'Open']);
  });

  it('a merged card says merged, and a cut closing links to cohorte', () => {
    seed(feat({ code: 'checkpoint', word: 'cp2' }, { phase: 'autopilot', checkpoint: { kind: 'cp2', reason: null, openedAt: 'x' } }));
    const { html, kind, buttons } = render(one(ticketStep(1, 'done', { endedAt: 0 })));
    expect(kind).toBe('done');
    expect(html).toContain('Merged. cohorte was interrupted while closing it');
    expect(html).toMatch(/fleet-card__time--done[^>]*>merged/);
    expect(buttons).toEqual(['Open in cohorte']);
  });

  it('a running card keeps saying it started without a dependency', () => {
    const dep = ticketStep(9, 'active', { key: 'ORB-398' });
    const step = ticketStep(1, 'active', { ticket: { startedWithout: ['r1:9'] }, cohorte: { behind: 3, phase: 'autopilot' } });
    const { html } = render(epicFleet([step, dep]));
    expect(html).toContain('Started without ORB-398');
    expect(html).toContain('· 3 behind main');
  });
});

describe('a PR closed without a merge (FR-48)', () => {
  it('asks nothing: no merge line, no Merge…, and the card says the PR is closed', () => {
    seed(feat({ code: 'person', word: 'merging' }, { phase: 'merging', pullRequest: { number: 236, url: 'u', state: 'OPEN', checks: null } }));
    const step = ticketStep(1, 'active', { cohorte: { phase: 'pr', pr: { number: 236, url: 'u', state: 'CLOSED', checks: null } } });
    const { html, kind, buttons } = render(one(step));
    expect(kind).toBe('active');
    expect(html).toContain('PR #236 closed without a merge');
    expect(html).not.toContain('is ready to merge');
    expect(buttons).not.toContain('Merge…');
  });
});

describe("Stop all's report stays on every card (FR-50)", () => {
  const notPausable = { pause: 'notPausable', phase: 'closing' } as const;
  it('a merged card says it cannot be paused', () => {
    seed(feat({}, { phase: 'closing' }));
    expect(render(one(ticketStep(1, 'done', { cohorte: notPausable }))).html).toContain("Can&#x27;t be paused: it is closing.");
  });
  it('a card that needs you says it too', () => {
    seed(feat({ code: 'person', word: 'merging' }, { phase: 'merging' }));
    const { kind, html } = render(one(ticketStep(1, 'active', { cohorte: { pause: 'elsewhere', phase: 'merging' } })));
    expect(kind).toBe('needsYou');
    expect(html).toContain('another driver runs it');
  });
});

describe('a close cohorte refused after a merge is said (FR-47)', () => {
  const refused = { phase: 'pr', holdError: { code: 'COHORTE_CLI_FAILED', message: 'nothing to drive\nmore' } } as const;
  it('on a running card', () => {
    seed(feat({}, { phase: 'pr' }));
    const { kind, html } = render(one(ticketStep(1, 'active', { cohorte: refused })));
    expect(kind).toBe('active');
    expect(html).toContain('Merged on GitHub, but cohorte refused to close it: nothing to drive. Francois sends it again.');
  });
  it('on a card that needs you', () => {
    seed(feat({ code: 'person', word: 'merge' }, { phase: 'pr' }));
    const { kind, html } = render(one(ticketStep(1, 'active', { cohorte: refused })));
    expect(kind).toBe('needsYou');
    expect(html).toContain('cohorte refused to close it');
  });
  it('a queued hold keeps its own words', () => {
    expect(render(one(ticketStep(1, 'queued', { cohorte: { hold: 'takeFailed', holdError: { code: 'COHORTE_CLI_FAILED', message: 'no' } } }))).html).not.toContain('refused to close');
  });
});

describe('a start without a dependency stays on the card (FR-43)', () => {
  const dep = ticketStep(9, 'active', { key: 'ORB-398' });
  const over = { ticket: { startedWithout: ['r1:9'] }, cohorte: { behind: 3, phase: 'autopilot' as const } };
  it('through a question', () => {
    seed(feat({ code: 'question', word: 'question', reason: 'Which?' }, { phase: 'autopilot', checkpoint: { kind: 'cp2', reason: null, openedAt: 'x' } }));
    const { kind, html } = render(epicFleet([ticketStep(1, 'active', over), dep]));
    expect(kind).toBe('needsYou');
    expect(html).toContain('Started without ORB-398');
    expect(html).toContain('· 3 behind main');
  });
  it('on a failed, a queued and a merged card', () => {
    seed(feat({ code: 'error' }, { phase: 'failed', error: 'boom' }));
    const failed = render(epicFleet([ticketStep(1, 'failed', over), dep]));
    expect(failed.html).toContain('Started without ORB-398');
    expect(failed.html).toContain('· 3 behind main');
    const queued = render(epicFleet([ticketStep(1, 'queued', { ticket: over.ticket, cohorte: { hold: 'takeFailed' } }), dep]));
    expect(queued.html).toContain('Started without ORB-398');
    const done = render(epicFleet([ticketStep(1, 'done', over), dep]));
    expect(done.html).toContain('Started without ORB-398');
    expect(done.html).not.toContain('behind main');
  });
});
