// FRAN-88 — what the timeline puts on screen for each state, whatever its colours: the row's words,
// its glyph, its bar or its text. The figures are covered by fleet-timeline.test.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fleetCards } from '../../lib/fleet-cards';
import { child, fleet, step } from './fleet.testutil';
import { FleetTimeline } from './FleetTimeline';

const f = fleet([
  step(1, 'run', 'active', { sessionId: 'c1' }),
  step(2, 'ask', 'active', { sessionId: 'c2' }),
  step(3, 'ended', 'done', { sessionId: 'c3', endedAt: 5000 }),
  step(4, 'broken', 'failed', { endedAt: 3000 }),
  step(5, 'later', 'queued', { afterKeys: ['r1:1', 'r1:4'] }),
]);
const sessions = [
  child('orch', 'running', { parentId: undefined }),
  child('c1', 'running', { startedAt: 1000 }),
  child('c2', 'awaiting_approval', { startedAt: 1000 }),
  child('c3', 'idle', { startedAt: 1000 }),
];
const html = renderToStaticMarkup(createElement(FleetTimeline, { fleet: f, cards: fleetCards(f, sessions), sessions, onPick: () => {} }));
const rows = html.split('<li>').slice(1);

describe('the timeline', () => {
  it('has one button per step, named by its state in words, with its glyph', () => {
    const expected = [
      ['Step 1, run: running', 'state-icon--running'],
      ['Step 2, ask: waiting for your approval', 'state-icon--approval'],
      ['Step 3, ended: done', 'state-icon--done'],
      ['Step 4, broken: failed, did not start', 'state-icon--failed'],
      ['Step 5, later: queued', 'state-icon--pending'],
    ];
    expect(rows).toHaveLength(expected.length);
    expected.forEach(([words, glyph], i) => {
      expect(rows[i]).toMatch(new RegExp(`^<button type="button"[^>]*aria-label="${words}`));
      expect(rows[i]).toContain(glyph);
    });
  });

  it('draws a bar, a text or a "next" chip', () => {
    expect(rows[0]).toContain('fleet-tl__bar--session');
    expect(rows[2]).toContain('fleet-tl__bar--done');
    expect(rows[3]).toContain('>did not start<');
    expect(rows[4]).toContain('>next<');
    expect(html.match(/>next</g)).toHaveLength(1);
  });

  it('heads with the tally and what holds the next step', () => {
    expect(html).toContain('1 of 5 done');
    expect(html).toContain('later won&#x27;t start: 4 did not finish');
  });
});
