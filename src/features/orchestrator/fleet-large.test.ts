// FRAN-90 — large plans (Figma 60d 439:46659): what changes past 8 steps, where the timeline stands
// in its window, and the one line the finished steps fold into.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionDerived } from '../../../contract/fleet-board';
import type { FleetStep } from '../../../contract/orchestrator';
import { fleetCards } from '../../lib/fleet-cards';
import { diffTotal, isLargeFleet, isOwnScroll, liveWindowStart } from './fleet-large';
import { child, fleet, step } from './fleet.testutil';
import { FleetDoneFold } from './FleetDoneFold';
import { FleetCards } from './FleetPane';
import { FleetTimeline } from './FleetTimeline';

/** One step per letter: `a`ctive, needs you (`?`), `d`one, `f`ailed, `q`ueued, dropped (`x`). */
function scene(kinds: string) {
  const steps: FleetStep[] = [...kinds].map((k, i) => {
    const name = `s${i + 1}`;
    if (k === 'q') return step(i + 1, name, 'queued');
    if (k === 'x') return step(i + 1, name, 'dropped');
    if (k === 'f') return step(i + 1, name, 'failed');
    return step(i + 1, name, k === 'a' ? 'active' : 'done', { sessionId: name });
  });
  const sessions = steps.filter((s) => s.sessionId).map((s, i) => child(s.sessionId!, kinds[steps.indexOf(s)] === '?' ? 'awaiting_input' : 'idle', { startedAt: i }));
  const f = fleet(steps);
  return { fleet: f, sessions, cards: fleetCards(f, sessions) };
}

const pane = (kinds: string, doneOpen = false) => renderToStaticMarkup(createElement(FleetCards, { ...scene(kinds), doneOpen, onToggleDone: () => {} }));
const timeline = (kinds: string) => renderToStaticMarkup(createElement(FleetTimeline, { ...scene(kinds), onPick: () => {} }));
const doneCards = (html: string) => html.match(/fleet-card--done/g)?.length ?? 0;

describe('past 8 steps', () => {
  it('is 9 painted steps: a dropped one does not count', () => {
    expect(isLargeFleet(scene('dddddddd').cards)).toBe(false);
    expect(isLargeFleet(scene('ddddddddx').cards)).toBe(false);
    expect(isLargeFleet(scene('ddddddddd').cards)).toBe(true);
  });

  it('the timeline scrolls and the finished cards fold, together, and not before', () => {
    expect(timeline('addddddd')).not.toContain('fleet-tl__rows--scroll');
    expect(pane('addddddd')).not.toContain('fleet-done');
    expect(doneCards(pane('addddddd'))).toBe(7);

    expect(timeline('adddddddd')).toContain('fleet-tl__rows--scroll');
    expect(pane('adddddddd')).toContain('8 done');
    expect(doneCards(pane('adddddddd'))).toBe(0);
    expect(doneCards(pane('adddddddd', true))).toBe(8);
  });

  it('never folds a step that asks or that failed, a finished one that asks again included', () => {
    const html = pane('ddd?ddffa');
    expect(html).toContain('5 done');
    expect(html.match(/fleet-card--needsYou/g)).toHaveLength(1);
    expect(html.match(/fleet-card--failed/g)).toHaveLength(2);
  });

  it('has no fold while nothing is done', () => {
    expect(pane('aaaaqqqqq')).not.toContain('fleet-done');
  });
});

describe('where the timeline stands', () => {
  const start = (kinds: string) => liveWindowStart(scene(kinds).cards);

  it('puts the first live step on top, as the mock does', () => {
    expect(start('dddda??afddq')).toBe(4);
    expect(start('dda' + 'q'.repeat(20))).toBe(2);
  });

  it('keeps the most live steps in view when they are far apart, the earliest on a tie', () => {
    expect(start('a' + 'd'.repeat(20) + 'aaa' + 'q'.repeat(20))).toBe(21);
    expect(start('da' + 'd'.repeat(20) + 'a' + 'q'.repeat(20))).toBe(1);
  });

  it('never leaves an empty row at the end', () => {
    expect(start('d'.repeat(11) + 'a')).toBe(4);
    expect(start('daaa')).toBe(0);
  });

  it('falls back on the next queued step, and has no place of its own once all has settled', () => {
    expect(start('d'.repeat(5) + 'q'.repeat(10))).toBe(5);
    expect(start('d'.repeat(12))).toBeNull();
  });
});

describe('whose scroll it was', () => {
  it("is the timeline's own when it lands where it was put, or is clamped by a shorter list", () => {
    expect(isOwnScroll({ top: 104, placed: 104, max: 200 })).toBe(true);
    expect(isOwnScroll({ top: 103.6, placed: 104, max: 200 })).toBe(true);
    expect(isOwnScroll({ top: 78, placed: 104, max: 78 })).toBe(true);
  });

  it("is the user's anywhere else", () => {
    expect(isOwnScroll({ top: 60, placed: 104, max: 200 })).toBe(false);
    expect(isOwnScroll({ top: 78, placed: 26, max: 78 })).toBe(false);
  });
});

describe('the fold', () => {
  const derived = (added: number | null, deleted: number | null, fileCount: number | null = 2) => ({ fileCount, addedLines: added, deletedLines: deleted }) as SessionDerived;

  it('adds up the known diffs only', () => {
    const { cards } = scene('dddd');
    const map = new Map([
      ['s1', derived(300, 80)],
      ['s2', derived(12, 8)],
      ['s3', derived(null, null)],
    ]);
    expect(diffTotal(cards, map)).toEqual({ added: 312, deleted: 88 });
  });

  it('gives no figure when none is known, or when every tree is clean', () => {
    const { cards } = scene('dd');
    expect(diffTotal(cards, new Map())).toBeNull();
    expect(diffTotal(cards, new Map([['s1', derived(0, 0, 0)]]))).toBeNull();
  });

  it('is a button that names the steps and says whether it is open', () => {
    const { cards } = scene('dd');
    const html = (open: boolean) => renderToStaticMarkup(createElement(FleetDoneFold, { cards, open, onToggle: () => {}, controls: 'x' }));
    expect(html(false)).toMatch(/<button[^>]*aria-expanded="false"/);
    expect(html(true)).toMatch(/<button[^>]*aria-expanded="true"/);
    expect(html(false)).toContain('2 done');
    expect(html(false)).toContain('s1 · s2');
  });
});
