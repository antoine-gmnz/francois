// CL-6 — the session panel rendered to static markup against the store's initial state
// (a server render reads `getInitialState`, so the test writes there).

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore } from '../../lib/cohorteStore';
import { featureState } from './cohorte.testutil';
import CohortePanelSection, { CohorteBadge } from './CohortePanelSection';
import CohorteWaitList from './CohorteWaitList';

const ROOT = '/r';
const session = { id: 's1', cwd: '/wt/a' } as SessionMeta;
const initial = useCohorteStore.getInitialState();

function seed(states: CohorteFeatureState[]) {
  Object.assign(initial, {
    detections: { '/wt/a': { state: 'detected', root: ROOT, supportedRange: '>=4.2.0 <5.0.0' } },
    roots: { [ROOT]: { tickets: [], features: Object.fromEntries(states.map((s) => [s.feature.id, s])), health: null, metrics: null, pollError: null, loaded: true } },
  });
}
const lead = (id: string, worktree: string | null = null) =>
  featureState({ code: 'lead', reason: `Why ${id}? Because.` }, { id, ticketId: id, title: `Title ${id}`, worktree, phase: 'framing', costUsd: 1.84 });
const render = () => renderToStaticMarkup(createElement(CohortePanelSection, { session, context: null }));
const count = (html: string, what: string) => html.split(what).length - 1;

beforeEach(() => seed([]));

describe('an unlinked session', () => {
  it('lists each wait on a row and opens no card by itself', () => {
    seed([lead('A'), lead('B')]);
    const html = render();
    expect(count(html, 'class="cohorte-wait__row')).toBe(2);
    expect(count(html, 'aria-expanded="false"')).toBe(2);
    expect(html).not.toContain('<textarea');
    expect(html).toContain('2 waiting');
    expect(html).toContain('Open tickets');
  });

  it('shows one card at most, under the open row', () => {
    const states = [lead('A'), lead('B')];
    const html = renderToStaticMarkup(createElement(CohorteWaitList, { root: ROOT, sessionId: 's1', states, now: 0, initialOpen: 'B' }));
    expect(count(html, '<textarea')).toBe(1);
    expect(html).toContain('aria-label="Reply on B"');
  });

  it('keeps a feature driven elsewhere on the list without counting it as waiting', () => {
    seed([lead('A'), featureState({ code: 'elsewhere' }, { id: 'E', ticketId: 'E' })]);
    const html = render();
    expect(count(html, 'class="cohorte-wait__row')).toBe(2);
    expect(html).toContain('1 waiting');
    expect(renderToStaticMarkup(createElement(CohorteBadge, { session }))).toBe('1');
  });

  it('says so when nothing waits', () => {
    expect(render()).toContain('Nothing in this project waits on you.');
  });
});

describe('a linked session', () => {
  it("shows its feature's compact card, with the full card's note rule", () => {
    seed([lead('A', '/wt/a'), lead('B')]);
    const html = render();
    expect(html).toContain('Title A');
    expect(html).toContain('$1.84');
    expect(count(html, '<textarea')).toBe(1);
    expect(html).toContain('Required — the lead reads it as-is');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reply/);
    expect(html).toContain('Open feature');
    expect(html).toContain('Tickets');
    expect(html).not.toContain('Title B');
  });

  it('shows the last three readable lines, the header as caption only', () => {
    const s = lead('A', '/wt/a');
    seed([{ ...s, drive: { pid: 1, log: '', running: false, tail: ['# cohorte lead A', 'lead: one', 'lead: two', 'lead: three', 'lead: four'] } }]);
    const html = render();
    expect(count(html, '<li class="drive-out__line')).toBe(3);
    expect(html).not.toContain('cohorte-tail');
    expect(html).not.toContain('>one<');
    expect(html).not.toContain('drive-out__line--header');
  });

  it('says what is going on when no card shows', () => {
    seed([featureState({}, { worktree: '/wt/a', phase: 'abandoned' })]);
    const html = render();
    expect(html).toContain('Abandoned');
    expect(html).toContain('its worktree and branch are kept');
    expect(html).not.toContain('cohorte-card');
  });
});
