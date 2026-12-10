import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '../../contract/common';
import { liveDotSize, sessionStateLabel, stateKindForStatus, STATE_KINDS } from './state-kind';

const ALL: SessionStatus[] = ['starting', 'running', 'awaiting_approval', 'awaiting_input', 'idle', 'done', 'error'];

describe('stateKindForStatus', () => {
  it('maps every session status onto a Figma State kind', () => {
    expect(stateKindForStatus('starting')).toBe('running');
    expect(stateKindForStatus('running')).toBe('running');
    expect(stateKindForStatus('awaiting_approval')).toBe('approval');
    expect(stateKindForStatus('awaiting_input')).toBe('question');
    expect(stateKindForStatus('idle')).toBe('idle');
    expect(stateKindForStatus('done')).toBe('done');
    expect(stateKindForStatus('error')).toBe('failed');
  });

  it('only ever returns a known kind', () => {
    for (const s of ALL) expect(STATE_KINDS).toContain(stateKindForStatus(s));
  });
});

describe('sessionStateLabel', () => {
  it('is a sentence-case word per status', () => {
    expect(sessionStateLabel('starting')).toBe('Starting');
    expect(sessionStateLabel('running')).toBe('Running');
    expect(sessionStateLabel('awaiting_approval')).toBe('Needs approval');
    expect(sessionStateLabel('awaiting_input')).toBe('Question');
    expect(sessionStateLabel('idle')).toBe('Idle');
    expect(sessionStateLabel('done')).toBe('Done');
    expect(sessionStateLabel('error')).toBe('Failed');
  });
});

// FRAN-58 (UN-6): the running glyph is the live dot, in three sizes chosen from
// the box each call site already reserves (10–16px), so nothing shifts.
describe('liveDotSize', () => {
  it('small boxes (header chip, pane headers, rail) take the 6px dot', () => {
    for (const box of [10, 11, 12]) expect(liveDotSize(box), String(box)).toBe(6);
  });

  it('roster and panel rows take the 9px dot', () => {
    for (const box of [13, 14]) expect(liveDotSize(box), String(box)).toBe(9);
  });

  it('the largest boxes take the 11px dot', () => {
    for (const box of [15, 16, 24]) expect(liveDotSize(box), String(box)).toBe(11);
  });
});
