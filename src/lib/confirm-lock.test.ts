import { describe, expect, it } from 'vitest';
import { confirmLock, confirmLockLine, isConfirmBusy } from './confirm-lock';

describe('confirmLock — one confirmation per root (jira-epic-cohorte FR-40)', () => {
  it('nothing open: nothing blocks', () => {
    expect(confirmLock(undefined, 'orb-1-a')).toBeNull();
  });

  it('a running confirmation for another ticket blocks, and names it', () => {
    expect(confirmLock({ ticket: 'orb-2-b', exitCode: null }, 'orb-1-a')).toEqual({ ticket: 'orb-2-b' });
  });

  it('the same ticket is not blocked: the button goes back to its own strip', () => {
    expect(confirmLock({ ticket: 'orb-1-a', exitCode: null }, 'orb-1-a')).toBeNull();
  });

  it('a finished confirmation never blocks the next one', () => {
    expect(confirmLock({ ticket: 'orb-2-b', exitCode: 0 }, 'orb-1-a')).toBeNull();
    expect(confirmLock({ ticket: 'orb-2-b', exitCode: 1 }, 'orb-1-a')).toBeNull();
  });

  it('the line says which ticket, in the words of the brief (74c)', () => {
    expect(confirmLockLine('ORB-398')).toBe('A confirmation for ORB-398 is still open — finish or cancel it first.');
  });

  it('COHORTE_CONFIRM_BUSY is told apart, so it is never shown as a failure', () => {
    expect(isConfirmBusy({ code: 'COHORTE_CONFIRM_BUSY', message: 'x' })).toBe(true);
    expect(isConfirmBusy({ code: 'INTERNAL', message: 'x' })).toBe(false);
    expect(isConfirmBusy(null)).toBe(false);
  });
});
