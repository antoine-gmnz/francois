import { describe, expect, it } from 'vitest';
import type { Cp4Proposal } from '../../../contract/jira-cohorte-bridge';
import { featureState } from './cohorte.testutil';
import { driveCaption, isClipped, panelWaits, toggleOpen, waitAsk, waitSince } from './panel-model';

const NOW = Date.parse('2026-12-12T10:10:00Z');

describe('panelWaits (CL-6 FR-6)', () => {
  it('lists what waits on you first, then what is driven elsewhere, and nothing else', () => {
    const states = [
      featureState({ code: 'elsewhere' }, { ticketId: 'E' }),
      featureState({ code: 'none' }, { ticketId: 'N' }),
      featureState({ code: 'lead' }, { ticketId: 'L' }),
      featureState({ code: 'error' }, { ticketId: 'F' }),
    ];
    expect(panelWaits(states).map((s) => s.feature.ticketId)).toEqual(['L', 'F', 'E']);
  });
});

describe('waitAsk', () => {
  it("is the card's own heading", () => {
    expect(waitAsk(featureState({ code: 'lead' }), null)).toBe('The lead asks');
    expect(waitAsk(featureState({ code: 'elsewhere' }), null)).toBe('Driven elsewhere');
  });

  it('says when the answer is taken only at a terminal', () => {
    expect(waitAsk(featureState({ code: 'question', answerAt: 'terminal' }), null)).toBe('Checkpoint 2 · at a terminal');
  });

  it("reads a CP4 held from Jira as the roster does, but never over another kind's card", () => {
    const held = { verdict: 'ok', by: { displayName: 'Léa M.' } } as unknown as Cp4Proposal;
    expect(waitAsk(featureState({ code: 'person', word: 'cp4' }), held)).toBe('CP4 · Léa accepted in Jira — confirm');
    expect(waitAsk(featureState({ code: 'lead' }), held)).toBe('The lead asks');
  });
});

describe('waitSince (FR-7)', () => {
  it('counts from the checkpoint, else from the last update', () => {
    const cp = featureState({ code: 'checkpoint' }, { checkpoint: { kind: 'cp1', reason: null, openedAt: '2026-12-12T10:04:00Z' }, updatedAt: '2026-12-12T10:09:00Z' });
    expect(waitSince(cp, NOW)).toBe('6m');
    expect(waitSince(featureState({ code: 'lead' }, { updatedAt: '2026-12-12T08:00:00Z' }), NOW)).toBe('2h');
  });

  it('says nothing for a feature someone else drives, or without a date', () => {
    expect(waitSince(featureState({ code: 'elsewhere' }), NOW)).toBeNull();
    expect(waitSince(featureState({ code: 'lead' }, { updatedAt: '' }), NOW)).toBeNull();
  });
});

describe('toggleOpen (FR-8)', () => {
  it('holds one id: another row replaces it, the same row closes it', () => {
    expect(toggleOpen(null, 'A')).toBe('A');
    expect(toggleOpen('A', 'B')).toBe('B');
    expect(toggleOpen('A', 'A')).toBeNull();
  });
});

describe('isClipped (FR-3)', () => {
  it('is true only when text is really hidden (one pixel of rounding is not)', () => {
    expect(isClipped({ scrollHeight: 90, clientHeight: 54 })).toBe(true);
    expect(isClipped({ scrollHeight: 54, clientHeight: 54 })).toBe(false);
    expect(isClipped({ scrollHeight: 55, clientHeight: 54 })).toBe(false);
  });
});

describe('driveCaption (FR-5)', () => {
  it('reads the header line', () => {
    const at = '2026-12-12T10:02:00Z';
    expect(driveCaption([`# cohorte lead T-42 — ${at}`, 'x'], null, NOW)).toMatch(/^lead · \S/);
    expect(driveCaption(['# cohorte autopilot T-42'], null, NOW)).toBe('autopilot');
  });

  it("falls back to the drive's start, else says nothing", () => {
    expect(driveCaption(['x'], '2026-12-12T10:02:00Z', NOW)).toMatch(/^started \S/);
    expect(driveCaption(['x'], null, NOW)).toBeNull();
  });
});
