// FRAN-50 (TC-9): follow the tail until the user scrolls up, then count what
// lands below and offer the way back.
import { describe, expect, it } from 'vitest';
import { countBlocksAfter, followDecision, jumpPillLabel, pinAfterReflow } from './follow-tail';

describe('followDecision', () => {
  const at = (top: number, height = 1000, client = 400) => ({ top, height, client });

  it('a smooth follow still short of the bottom never unpins (it only moves down)', () => {
    expect(followDecision({ top: 100, height: 1000 }, at(300), true)).toBeNull();
  });

  it('moving up while pinned unpins — even by a few pixels', () => {
    expect(followDecision({ top: 600, height: 1000 }, at(590), true)).toBe('unpin');
  });

  it('content shrinking under a pinned view is not the user', () => {
    expect(followDecision({ top: 600, height: 1000 }, at(500, 900), true)).toBeNull();
  });

  it('a taller viewport clamping scrollTop down at the bottom is not the user', () => {
    // A banner dismissed: client 400 → 500, the browser clamps top 600 → 500.
    expect(followDecision({ top: 600, height: 1000 }, at(500, 1000, 500), true)).toBeNull();
  });

  it('moving up while content grows still unpins', () => {
    expect(followDecision({ top: 600, height: 1000 }, at(550, 1200), true)).toBe('unpin');
  });

  it('a sub-pixel jitter is not a scroll', () => {
    expect(followDecision({ top: 600, height: 1000 }, at(599.5), true)).toBeNull();
  });

  it('coming back within the band re-pins; staying away does nothing', () => {
    expect(followDecision({ top: 100, height: 1000 }, at(570), false)).toBe('repin');
    expect(followDecision({ top: 100, height: 1000 }, at(300), false)).toBeNull();
  });
});

describe('countBlocksAfter', () => {
  const blocks = ['a', 'b', 'c', 'd'].map((blockId) => ({ blockId }));

  it('counts the blocks after the anchor', () => {
    expect(countBlocksAfter(blocks, 'b')).toBe(2);
    expect(countBlocksAfter(blocks, 'd')).toBe(0);
  });

  it('a prepended page does not change the count', () => {
    expect(countBlocksAfter([{ blockId: 'x' }, { blockId: 'y' }, ...blocks], 'b')).toBe(2);
  });

  it('no anchor, or an anchor no longer held, is 0', () => {
    expect(countBlocksAfter(blocks, null)).toBe(0);
    expect(countBlocksAfter(blocks, 'zz')).toBe(0);
  });
});

describe('jumpPillLabel', () => {
  it('says how many are new, or just the way back', () => {
    expect(jumpPillLabel(3)).toBe('↓ 3 new');
    expect(jumpPillLabel(1)).toBe('↓ 1 new');
    expect(jumpPillLabel(0)).toBe('↓ latest');
  });
});

describe('pinAfterReflow (FRAN-61)', () => {
  it('a reopened turn that pushed the tail off screen stops following', () => {
    expect(pinAfterReflow({ top: 0, height: 2000, client: 600 }, true)).toBe('unpin');
  });
  it('still at the bottom keeps following', () => {
    expect(pinAfterReflow({ top: 1400, height: 2000, client: 600 }, true)).toBeNull();
  });
  it('folded back to the bottom follows again', () => {
    expect(pinAfterReflow({ top: 390, height: 1000, client: 600 }, false)).toBe('repin');
  });
  it('folded back but still reading above stays put', () => {
    expect(pinAfterReflow({ top: 0, height: 1000, client: 600 }, false)).toBeNull();
  });
});
