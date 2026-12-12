// FRAN-85 — every FleetCardKind has its card, with its DOM id and its actions. Rendered off the
// stores' initial state: what a card reads live from its child is covered by fleet-card-view.test.

import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppError, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetCardDomId, fleetCards, type FleetCard } from '../../lib/fleet-cards';
import { queuedWait } from './fleet-card-view';
import { child, fleet, step } from './fleet.testutil';
import { FleetCardActive } from './FleetCardActive';
import { FleetCardDone } from './FleetCardDone';
import { FleetCardFailed } from './FleetCardFailed';
import { FleetCardNeedsYou } from './FleetCardNeedsYou';
import { FleetCardQueued } from './FleetCardQueued';

const f: FleetState = fleet([
  step(1, 'run', 'active', { sessionId: 'c1' }),
  step(2, 'ask', 'active', { sessionId: 'c2' }),
  step(3, 'done', 'done', { sessionId: 'c3' }),
  step(4, 'broken', 'failed', { error: { code: 'INTERNAL', message: 'branch already in use' } as AppError }),
  step(5, 'broken-later', 'failed', { sessionId: 'c5' }),
  step(6, 'gone', 'dropped'),
  step(7, 'next', 'queued', { afterKeys: ['r1:1', 'r1:4', 'r1:6'] }),
  step(8, 'reserved', 'active'),
]);
const sessions: SessionMeta[] = [child('c1', 'running'), child('c2', 'awaiting_input'), child('c3', 'idle'), child('c5', 'error')];
const cards = new Map(fleetCards(f, sessions).map((c) => [c.step.step.name, c]));

const COMPONENT: Record<FleetCard['kind'], unknown> = {
  active: FleetCardActive,
  needsYou: FleetCardNeedsYou,
  done: FleetCardDone,
  failed: FleetCardFailed,
  queued: FleetCardQueued,
};

function render(name: string): { html: string; actions: string[] } {
  const card = cards.get(name)!;
  const props = { card, orchestratorId: f.orchestratorId, wait: queuedWait(card.step, f, sessions) };
  const html = renderToStaticMarkup(createElement(COMPONENT[card.kind] as FunctionComponent<typeof props>, props));
  return { html, actions: [...html.matchAll(/<button[^>]*?(?:aria-label="([^"]*)"[^>]*)?>([^<]*)/g)].map((m) => m[1] ?? m[2]) };
}

describe('the fleet cards', () => {
  it('each carry the id of their step, session or not', () => {
    for (const [name, card] of cards) expect(render(name).html).toContain(`id="${fleetCardDomId(card.key)}"`);
  });

  it('offer the actions of their kind', () => {
    expect(render('run').actions).toEqual(['Open']);
    expect(render('ask').actions).toEqual(['Open']);
    expect(render('done').actions).toEqual(['Review']);
    expect(render('next').actions).toEqual(['Start now', 'Drop next']);
    expect(render('broken').actions).toEqual(['Drop']);
  });

  it('offer Open on a failure whose session did start, and nothing to open before one exists', () => {
    expect(render('broken-later').actions).toEqual(['Drop', 'Open']);
    expect(render('reserved').actions).toEqual([]);
  });

  it('say what matters: the task, the failure, the question', () => {
    expect(render('run').html).toContain('do run');
    expect(render('broken').html).toContain('branch already in use');
    expect(render('ask').html).toContain('Asked you a question');
  });

  it('show a failed or dropped dependency on the queued card', () => {
    const { html } = render('next');
    expect(html).toMatch(/fleet-wait__dep fleet-wait__dep--gone" title="broken · failed"/);
    expect(html).toMatch(/fleet-wait__dep fleet-wait__dep--gone" title="gone · dropped"/);
    expect(html).toContain('did not finish');
  });
});
