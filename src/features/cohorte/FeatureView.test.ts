// CL-7 — the CP1 card's decisions, and each thing drawn once in the feature view. Static
// markup against the store's initial state, as in CohortePanelSection.test.ts.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { featureState } from './cohorte.testutil';
import FeatureView from './FeatureView';
import WaitingCard from './WaitingCard';

const ROOT = '/r';
const AT = '2026-12-12T10:00:00Z';
const decided = [
  { stage: '', question: 'Which scheduler?', chosen: 'node-cron', by: 'decider', source: { kind: 'spec', ref: '§5', quote: 'cron only' }, rationale: null, at: AT },
  { stage: 'cp1', question: 'CP1 · the plan', chosen: 'correct', by: 'remote', rationale: null, at: AT },
];
const build = { stage: 'build', model: 'sonnet', status: 'done', costUsd: 0.5, startedAt: AT, endedAt: '2026-12-12T10:04:12Z', note: null };

const cp1 = (over: Partial<CohorteFeatureState['feature']> = {}, extra: Partial<CohorteFeatureState> = {}) =>
  featureState({ code: 'checkpoint', word: 'cp1', reason: 'The plan is ready.' }, { phase: 'freezing', decisions: decided, ...over }, extra);
const view = (s: CohorteFeatureState) => {
  Object.assign(useCohorteStore.getInitialState(), { roots: { [ROOT]: { tickets: [], features: { 'T-42': s }, health: null, metrics: null, pollError: null, loaded: true } } });
  return renderToStaticMarkup(createElement(FeatureView, { root: ROOT, ticketId: 'T-42' }));
};
const count = (html: string, what: string) => html.split(what).length - 1;

describe('the CP1 card (FR-13, FR-14)', () => {
  it('lists what the lead decided, with its source', () => {
    const html = renderToStaticMarkup(createElement(WaitingCard, { root: ROOT, state: cp1() }));
    expect(html).toContain('What the lead decided · 1');
    expect(html).toContain('node-cron');
    expect(html).toContain('spec §5');
    expect(html).not.toContain('CP1 · the plan<');
  });

  it('only counts them in the session panel', () => {
    const html = renderToStaticMarkup(createElement(WaitingCard, { root: ROOT, state: cp1(), compact: true }));
    expect(html).toContain('1 decision taken by the lead');
    expect(html).not.toContain('node-cron');
  });

  it('shows no list on another checkpoint', () => {
    const s = featureState({ code: 'person', word: 'cp3' }, { decisions: decided });
    expect(renderToStaticMarkup(createElement(WaitingCard, { root: ROOT, state: s }))).not.toContain('What the lead decided');
  });
});

describe('Open the spec / Open log (FR-17)', () => {
  it('offers the spec on the CP1 card only when one is known, in both forms', () => {
    const card = (s: CohorteFeatureState, compact = false) => renderToStaticMarkup(createElement(WaitingCard, { root: ROOT, state: s, compact }));
    const spec = '/r/specs/T-42.md';
    expect(card(cp1({ spec }))).toContain('Open the spec');
    expect(card(cp1({ spec, decisions: [] }))).toContain('Open the spec');
    expect(card(cp1({ spec }), true)).toContain('Open the spec');
    for (const none of [undefined, null]) expect(card(cp1({ spec: none }))).not.toContain('Open the spec');
    expect(card(featureState({ code: 'person', word: 'cp3' }, { spec }))).not.toContain('Open the spec');
  });

  it('offers the log only when the drive has one', () => {
    const drive = { pid: 1, log: '/x/T-42.log', running: false, tail: [] };
    expect(view(cp1({}, { drive }))).toContain('Open log');
    expect(view(cp1({}, { drive: { ...drive, log: '' } }))).not.toContain('Open log');
    expect(view(cp1())).not.toContain('Open log');
  });
});

describe('each thing once (FR-15)', () => {
  it("takes the card's decisions out of the Decisions block, and only those", () => {
    const html = view(cp1());
    expect(count(html, 'Which scheduler?')).toBe(1);
    expect(count(html, 'CP1 · the plan<') + count(html, 'CP1 · the plan →')).toBeGreaterThan(0);
  });

  it('folds Runs while the output draws the stages, and leaves it open otherwise', () => {
    const drive = { pid: 1, log: '', running: false, tail: ['▶ build · sonnet'] };
    const drawn = view(cp1({ stages: [build] }, { drive }));
    expect(drawn).toContain('4m 12s');
    expect(drawn).not.toContain('<table');
    expect(drawn).toContain('Runs · 1');
    expect(view(cp1({ stages: [build] }))).toContain('<table');
  });
});
