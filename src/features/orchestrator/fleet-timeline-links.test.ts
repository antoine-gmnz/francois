// FRAN-88 — the geometry of the links, against the measures of the mock (Figma 435:46295).

import { describe, expect, it } from 'vitest';
import type { TimelineLink } from './fleet-timeline';
import { CHIP_WIDTH, linkGutter, linkPath } from './fleet-timeline-links';

const link = (from: number, to: number, over: Partial<TimelineLink> = {}): TimelineLink => ({ from, to, lane: 0, side: 'time', blocked: false, ...over });

describe('the links', () => {
  it('match the mock with one queued step', () => {
    const links = [link(0, 4), link(1, 4)];
    const gutter = linkGutter(links, true);
    expect(gutter).toEqual({ chip: 28, width: 80 });
    expect(linkPath(links[0], gutter)).toBe('M5 13.5H20.5V117.5H28');
  });

  it('make room for each lane, and keep every line clear of the chips', () => {
    const links = [link(0, 3), link(1, 4, { lane: 1 }), link(3, 5, { side: 'queue' })];
    const gutter = linkGutter(links, true);
    expect(gutter.chip).toBe(36);
    expect(linkPath(links[1], gutter)).toBe('M5 39.5H28.5V117.5H36');
    expect(linkPath(links[2], gutter)).toBe('M77 91.5H84.5V143.5H77');
    expect(gutter.width).toBeGreaterThan(84.5);
  });

  it('leave a chip its place when nothing is linked, and none when nothing is queued', () => {
    expect(linkGutter([], true).width).toBeGreaterThan(CHIP_WIDTH);
    expect(linkGutter([], false).width).toBe(24);
  });
});
