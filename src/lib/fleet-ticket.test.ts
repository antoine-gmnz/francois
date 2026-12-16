// jira-epic-cohorte FR-41, FR-45 — a ticket step's card follows its feature; a session step's does
// not change.

import { describe, expect, it } from 'vitest';
import type { CohorteWaitingCode } from '../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../contract/common';
import { featureState } from '../features/cohorte/cohorte.testutil';
import { fleetCardKind, fleetCards } from './fleet-cards';
import { cp0Ready, cp0ReadyCount, ticketCardKind, WAITING_ASK } from './fleet-ticket';
import { epicFleet, rootsOf, ticketStep } from './fleet-ticket.testutil';

const waitingOn = (code: CohorteWaitingCode) => featureState({ code }, { ticketId: 'orb-401-x', id: 'orb-401-x' });

describe('ticketCardKind', () => {
  it('reads an active ticket from every waiting code of its feature', () => {
    const step = ticketStep(1, 'active');
    const kinds = Object.fromEntries((Object.keys(WAITING_ASK) as CohorteWaitingCode[]).map((c) => [c, ticketCardKind(step, waitingOn(c), undefined)]));
    expect(kinds).toEqual({
      none: { kind: 'active', ask: null },
      lead: { kind: 'needsYou', ask: 'question' },
      checkpoint: { kind: 'needsYou', ask: 'approval' },
      question: { kind: 'needsYou', ask: 'question' },
      person: { kind: 'needsYou', ask: 'approval' },
      elsewhere: { kind: 'active', ask: null },
      error: { kind: 'active', ask: null },
    });
  });

  it('a PR closed without a merge is no merge to answer (FR-48)', () => {
    const closed = ticketStep(1, 'active', { cohorte: { phase: 'pr', pr: { number: 9, url: 'u', state: 'CLOSED', checks: null } } });
    expect(ticketCardKind(closed, waitingOn('person'), undefined)).toEqual({ kind: 'active', ask: null });
    const open = ticketStep(1, 'active', { cohorte: { phase: 'pr', pr: { number: 9, url: 'u', state: 'OPEN', checks: null } } });
    expect(ticketCardKind(open, waitingOn('person'), undefined)).toEqual({ kind: 'needsYou', ask: 'approval' });
  });

  it('keeps an active ticket active until its feature is read', () => {
    expect(ticketCardKind(ticketStep(1, 'active'), undefined, undefined)).toEqual({ kind: 'active', ask: null });
  });

  it('never makes a merged step need you again (FR-8)', () => {
    expect(ticketCardKind(ticketStep(1, 'done'), waitingOn('checkpoint'), undefined).kind).toBe('done');
  });

  it('makes a ticket held by its CP0 alone, dependencies merged, a needs-you card', () => {
    const dep = ticketStep(1, 'done');
    const held = ticketStep(2, 'queued', { after: [1], cohorte: { hold: 'cp0' } });
    expect(ticketCardKind(held, undefined, epicFleet([dep, held]))).toEqual({ kind: 'needsYou', ask: 'approval' });
    expect(cp0ReadyCount(epicFleet([dep, held]))).toBe(1);
  });

  it('keeps a CP0 ticket queued while a dependency still runs', () => {
    const dep = ticketStep(1, 'active');
    const held = ticketStep(2, 'queued', { after: [1], cohorte: { hold: 'cp0' } });
    const f = epicFleet([dep, held]);
    expect(cp0Ready(held, f)).toBe(false);
    expect(ticketCardKind(held, undefined, f).kind).toBe('queued');
    expect(cp0ReadyCount(f)).toBe(0);
  });

  it('reads failed and dropped steps as failed', () => {
    expect(ticketCardKind(ticketStep(1, 'failed'), undefined, undefined).kind).toBe('failed');
    expect(ticketCardKind(ticketStep(1, 'dropped'), undefined, undefined).kind).toBe('failed');
  });
});

describe('fleetCards with tickets', () => {
  it('reads the feature from the roots by the ticket root and cohorte id', () => {
    const f = epicFleet([ticketStep(1, 'active')]);
    expect(fleetCards(f, [], rootsOf(waitingOn('lead')))[0]).toMatchObject({ kind: 'needsYou', ask: 'question' });
    expect(fleetCards(f, [])[0].kind).toBe('active');
  });

  it('still lets a host session parked on its own approval need you', () => {
    const host = { id: 'h', status: 'awaiting_approval' } as SessionMeta;
    expect(fleetCardKind(ticketStep(1, 'active', { sessionId: 'h' }), host).kind).toBe('needsYou');
  });
});

describe('an epic orchestrator needs you for its CP0s (FR-45)', () => {
  it('is in the one trigger source, says how many, and its pill asks', async () => {
    const { orchestratorPhase, orchestratorRosterLine, pendingOrchestratorIds, budgetHolds } = await import('./orchestrator-attention');
    const dep = ticketStep(1, 'done');
    const held = ticketStep(2, 'queued', { after: [1], cohorte: { hold: 'cp0' } });
    const f = epicFleet([dep, held]);
    const o = { id: 'o1', orchestrator: { scope: [] } } as unknown as SessionMeta;
    expect([...pendingOrchestratorIds([o], { o1: f })]).toEqual(['o1']);
    expect(orchestratorPhase(f, [])).toEqual({ kind: 'yes', tickets: 1 });
    expect(orchestratorRosterLine({ kind: 'yes', tickets: 2 })?.text).toBe('2 tickets wait for your yes');
    // The token budget never holds an epic's queue (FR-13).
    expect(budgetHolds(epicFleet([held], { tokensUsed: 9e9 }))).toBe(false);
    expect(orchestratorPhase(epicFleet([ticketStep(1, 'active')]), [])).toMatchObject({ kind: 'conducting', tickets: true });
  });
});

describe('ticketFeature', () => {
  it('finds the root by its path when the store wrote it another way', async () => {
    const { ticketFeature } = await import('./fleet-ticket');
    const state = waitingOn('lead');
    const step = ticketStep(1, 'active', { ticket: { root: 'C:\\code\\orbit' } });
    expect(ticketFeature(step, { 'c:/code/orbit': { features: { 'orb-401-x': state } } })).toBe(state);
    expect(ticketFeature(step, { '/elsewhere': { features: { 'orb-401-x': state } } })).toBeUndefined();
  });
});
