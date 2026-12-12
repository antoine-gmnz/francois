// FRAN-82 — "without `stages` / `decisions` (and without `spec` / a log) the rendering is the first
// wave's": the markup of CL-1's CP1 card and CL-3's readable tail, recorded before CL-6/CL-7/CL-8
// touched them. An intended change to either card updates these on purpose, never by accident.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { featureState } from './cohorte.testutil';
import DriveOutput from './DriveOutput';
import WaitingCard from './WaitingCard';

const TAIL = [
  '# cohorte autopilot T-42 --project /r --no-interactive',
  '▶ build · sonnet',
  '  decider: Which validation library? → zod (Recommended) (spec §5)',
  '✓ build · done ($0.50)',
  'error: npm test failed',
  '▶ fix · sonnet',
];

describe('first-wave rendering, unchanged without the new data', () => {
  it('the readable tail', () => {
    expect(renderToStaticMarkup(createElement(DriveOutput, { tail: TAIL, now: 0 }))).toMatchInlineSnapshot(`"<ol class="drive-out" aria-label="Drive output"><li class="drive-out__line drive-out__line--header" title="# cohorte autopilot T-42 --project /r --no-interactive"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-square-terminal drive-out__icon" aria-hidden="true"><path d="m7 11 2-2-2-2"></path><path d="M11 13h4"></path><rect width="18" height="18" x="3" y="3" rx="2" ry="2"></rect></svg><strong class="drive-out__verb">autopilot</strong><span class="drive-out__args">T-42</span></li><li class="drive-out__line drive-out__line--step" title="▶ build · sonnet"><span class="drive-out__step">build</span><span class="drive-out__src">sonnet</span></li><li class="drive-out__line drive-out__line--speaker" title="  decider: Which validation library? → zod (Recommended) (spec §5)"><span class="drive-out__who drive-out__who--teal">decider</span><span class="drive-out__text"><span class="drive-out__q">Which validation library?</span><span class="drive-out__arrow" aria-hidden="true">→</span><strong class="drive-out__a">zod (Recommended)</strong><span class="drive-out__src">spec §5</span></span></li><li class="drive-out__line drive-out__line--plain" title="✓ build · done ($0.50)"><span class="drive-out__text drive-out__text--plain">✓ build · done ($0.50)</span></li><li class="drive-out__line drive-out__line--error" title="error: npm test failed"><span class="drive-out__who">error</span><span class="drive-out__text">npm test failed</span></li><li class="drive-out__line drive-out__line--step" title="▶ fix · sonnet"><span class="drive-out__step">fix</span><span class="drive-out__src">sonnet</span></li></ol>"`);
  });

  it('the CP1 card', () => {
    const state = featureState(
      { code: 'checkpoint', word: 'cp1', reason: 'The plan is ready. Approve it, or correct it.' },
      { phase: 'freezing', checkpoint: { kind: 'cp1', reason: 'the plan is ready', openedAt: 'x' } },
    );
    expect(renderToStaticMarkup(createElement(WaitingCard, { root: '/r', state }))).toMatchInlineSnapshot(`"<section class="cohorte-card cohorte-card--cp1" tabindex="0" aria-label="Cohorte · T-42" aria-busy="false"><header class="cohorte-card__head"><span class="state-icon state-icon--approval" style="--icon-size:14px;--icon-src:url(&quot;/src/assets/icons/state-approval.svg&quot;)" aria-hidden="true"></span><span class="cohorte-card__heading">Checkpoint 1 · the plan</span><span class="cohorte-card__phase">· freezing</span><span class="cohorte-card__head-end"><span class="tag">T-42</span></span></header><p class="cohorte-card__title">The plan is ready.</p><p class="cohorte-card__context">Approve it, or correct it.</p><div class="cohorte-card__answer"><textarea class="cohorte-card__reply" aria-label="Reply on T-42" placeholder="Your words — required for Approve and for Correct" rows="3"></textarea><div class="cohorte-card__answer-foot"><span class="cohorte-card__rule">Required for Approve and for Correct — Cohorte keeps them as your validation</span><div class="cohorte-card__actions"><span class="cohorte-card__yes-hint">confirm by typing yes</span><button type="button" class="btn btn--danger btn--sm"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-shield-check" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"></path><path d="m9 12 2 2 4-4"></path></svg>Abandon…</button><button type="button" class="btn btn--secondary btn--sm is-disabled" disabled="">Correct</button><button type="button" class="btn btn--attention btn--sm is-disabled" disabled="">Approve</button></div></div></div></section>"`);
  });
});
