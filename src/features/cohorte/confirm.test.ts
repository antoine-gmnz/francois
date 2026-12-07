import { describe, expect, it } from 'vitest';
import { CONFIRM_IDLE_MS, confirmOutcome, decisionLabel, isValidConfirmInput, lastLines, plainOutput } from './confirm';

describe('plainOutput', () => {
  it('strips colour, cursor and title sequences and normalises CR', () => {
    expect(plainOutput('\u001b[1;32mShip T-42?\u001b[0m (yes/no)\r\n')).toBe('Ship T-42? (yes/no)\n');
    expect(plainOutput('\u001b]0;title\u0007hi\u001b[2K\rok')).toBe('hi\nok');
  });

  it('works on the accumulated text when an escape straddles two chunks', () => {
    const a = '\u001b[1;3';
    const b = '2mhello\u001b[0m';
    expect(plainOutput(a + b)).toBe('hello');
  });
});

describe('lastLines', () => {
  it('returns the last non-empty lines', () => {
    expect(lastLines('a\n\nb\r\nc\n', 2)).toEqual(['b', 'c']);
  });
});

describe('isValidConfirmInput (FR-15 mirror)', () => {
  it('accepts typed printable text and refuses empty, long or control input', () => {
    expect(isValidConfirmInput('yes')).toBe(true);
    expect(isValidConfirmInput('')).toBe(false);
    expect(isValidConfirmInput('y'.repeat(257))).toBe(false);
    expect(isValidConfirmInput('ye\ns')).toBe(false);
    expect(isValidConfirmInput('yes\r')).toBe(false);
    expect(isValidConfirmInput('\u001b[A')).toBe(false);
  });
});

describe('confirmOutcome', () => {
  it('maps the exit code, with the documented timeout assumption', () => {
    expect(confirmOutcome({ exitCode: null, submitted: false, elapsedMs: 5 })).toBe('running');
    expect(confirmOutcome({ exitCode: 0, submitted: true, elapsedMs: 5 })).toBe('done');
    expect(confirmOutcome({ exitCode: 1, submitted: true, elapsedMs: 5 })).toBe('declined');
    expect(confirmOutcome({ exitCode: 1, submitted: false, elapsedMs: 10 })).toBe('declined');
    expect(confirmOutcome({ exitCode: 1, submitted: false, elapsedMs: CONFIRM_IDLE_MS })).toBe('timed-out');
  });
});

describe('decisionLabel', () => {
  it('names each decision', () => {
    expect(decisionLabel({ kind: 'cp3-approve', ticket: 'T-1' })).toBe('Approve and ship T-1');
    expect(decisionLabel({ kind: 'cp2-reframe', ticket: 'T-1', note: 'n' })).toBe('Reframe T-1');
    expect(decisionLabel({ kind: 'cp0', ticket: 'T-1', to: 'rejected' })).toBe('Reject T-1');
    expect(decisionLabel({ kind: 'accept', ticket: 'T-1', verdict: 'not-quite' })).toBe('Send T-1 back');
  });
});
