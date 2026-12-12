// FRAN-88 — where the timeline's links run, in pixels: the strip right of the "now" line (Figma 60c
// 435:46341-46347) has a fixed width, unlike the axis. The links of a queued step go down a vertical
// line of their own to its chip; between two queued steps, they pass right of the chips.

import type { TimelineLink } from './fleet-timeline';

export const ROW_HEIGHT = 26;
export const CHIP_WIDTH = 41;

const START = 5;
const FIRST_LANE = 20;
const LANE = 8;
/** Between a chip and the line beside it. */
const CHIP_GAP = 8;
/** Right of the chips when no link passes there. */
const END = 11;
/** With nothing queued, half the label of "now" still hangs over the end of the axis. */
const EMPTY = 24;

export interface LinkGutter {
  width: number;
  /** The left edge of every chip. */
  chip: number;
}

export function linkGutter(links: readonly TimelineLink[], hasQueued: boolean): LinkGutter {
  if (!hasQueued) return { width: EMPTY, chip: 0 };
  const lanes = (side: TimelineLink['side']) => links.reduce((n, l) => (l.side === side ? Math.max(n, l.lane + 1) : n), 0);
  const chip = FIRST_LANE + Math.max(0, lanes('time') - 1) * LANE + CHIP_GAP;
  const beyond = lanes('queue');
  return { chip, width: chip + CHIP_WIDTH + (beyond > 0 ? CHIP_GAP + (beyond - 1) * LANE + 1 : END) };
}

/** One dependency as an SVG path, on half pixels so that a 1px line stays sharp. */
export function linkPath({ from, to, lane, side }: TimelineLink, { chip }: LinkGutter): string {
  const y = (row: number) => row * ROW_HEIGHT + ROW_HEIGHT / 2 + 0.5;
  if (side === 'time') return `M${START} ${y(from)}H${FIRST_LANE + lane * LANE + 0.5}V${y(to)}H${chip}`;
  const edge = chip + CHIP_WIDTH;
  return `M${edge} ${y(from)}H${edge + CHIP_GAP + lane * LANE - 0.5}V${y(to)}H${edge}`;
}
