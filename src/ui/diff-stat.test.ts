// FRAN-85 — the diffstat the roster and the fleet cards share.

import { describe, expect, it } from 'vitest';
import type { SessionDerived } from '../../contract/fleet-board';
import { diffBlocks, formatLineCount, workLine } from './diff-stat';

function derived(over: Partial<SessionDerived> = {}): SessionDerived {
  return { fileCount: null, runningAgentCount: 0, addedLines: null, deletedLines: null, ...over };
}

describe('workLine', () => {
  it("is the design's own line for a dirty tree", () => {
    expect(workLine(derived({ fileCount: 6, addedLines: 184, deletedLines: 52 }))).toEqual({
      added: 184,
      deleted: 52,
      note: '6 files',
    });
  });

  it('says "file" for one', () => {
    expect(workLine(derived({ fileCount: 1, addedLines: 3, deletedLines: 0 }))?.note).toBe('1 file');
  });

  it('is absent for a clean tree — a row that says "0 files" every time is the repetition 12b removes', () => {
    expect(workLine(derived({ fileCount: 0, addedLines: 0, deletedLines: 0 }))).toBeNull();
  });

  it('is absent while the counts are still unknown', () => {
    expect(workLine(undefined)).toBeNull();
    expect(workLine(derived({ fileCount: null }))).toBeNull();
    // A file count without totals (diff.changed landed, the summary has not).
    expect(workLine(derived({ fileCount: 4 }))).toBeNull();
  });
});

describe('formatLineCount', () => {
  it('prints small counts verbatim', () => {
    expect(formatLineCount(0)).toBe('0');
    expect(formatLineCount(184)).toBe('184');
    expect(formatLineCount(999)).toBe('999');
  });

  it("switches to K at four figures, the design's own +1.2K", () => {
    expect(formatLineCount(1200)).toBe('1.2K');
    expect(formatLineCount(1000)).toBe('1.0K');
  });

  it('drops the decimal past ten thousand', () => {
    expect(formatLineCount(12_400)).toBe('12K');
  });
});

describe('diffBlocks', () => {
  const shape = (a: number, d: number) => diffBlocks(a, d).map((k) => k[0]).join('');

  it('splits five blocks in proportion', () => {
    expect(shape(184, 52)).toBe('aaaad');
    expect(shape(10, 10)).toBe('aaadd');
    expect(shape(8, 0)).toBe('aaaaa');
    expect(shape(0, 8)).toBe('ddddd');
  });

  it('never loses a side that changed', () => {
    expect(shape(5000, 1)).toBe('aaaad');
    expect(shape(1, 5000)).toBe('adddd');
  });

  it('is neutral when no line was counted', () => {
    expect(shape(0, 0)).toBe('nnnnn');
  });
});
