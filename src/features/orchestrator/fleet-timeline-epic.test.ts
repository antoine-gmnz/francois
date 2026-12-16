// jira-epic-cohorte brief 74 — an epic's timeline: merged instead of done, days past 24 hours, and
// what the next ticket waits on by its key. A session fleet's timeline is unchanged.

import { describe, expect, it } from 'vitest';
import { fleetCards } from '../../lib/fleet-cards';
import { epicFleet, ticketStep } from '../../lib/fleet-ticket.testutil';
import { fleetCountItems, fleetCounts } from './fleet-view';
import { axisDays, axisTicks, fleetTimeline } from './fleet-timeline';

const HOUR = 3_600_000;

describe("an epic's timeline", () => {
  const f = epicFleet([ticketStep(1, 'done', { endedAt: 10 }), ticketStep(2, 'active'), ticketStep(3, 'queued', { key: 'ORB-417', after: [2] })]);
  const t = fleetTimeline({ fleet: f, cards: fleetCards(f, []), sessions: [], runningSince: new Map(), waitingSince: new Map(), now: 50 * HOUR });

  it('counts merged steps', () => {
    expect(t.done).toBe('1 of 3 merged');
    expect(fleetCountItems(fleetCounts(fleetCards(f, [])), { merged: true }).map((c) => c.label)).toContain('1 merged');
  });

  it('names the next ticket by its key, waiting for a merge', () => {
    expect(t.next).toBe('ORB-417 starts when 2 is merged');
  });

  it('writes days past 24 hours', () => {
    expect(axisDays(5 * 60_000)).toBe('5:00');
    expect(axisDays(24 * HOUR)).toBe('1d');
    expect(axisDays(52 * HOUR)).toBe('2d 4h');
    expect(axisTicks(4 * 24 * HOUR, false, axisDays).map((x) => x.label)).toEqual(['0:00', '1d', '2d', '3d', '4d']);
  });
});
