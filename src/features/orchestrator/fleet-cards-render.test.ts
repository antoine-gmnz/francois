// FRAN-85 — every FleetCardKind has its card, with its DOM id and its actions. Rendered off the
// stores' initial state: what a card reads live from its child is covered by fleet-card-view.test.

import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppError, PermissionAsk, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { submitRequestReply } from '../../lib/request-replies';
import { fleetCardDomId, fleetCards, type FleetCard } from '../../lib/fleet-cards';
import { queuedWait } from './fleet-card-view';
import { child, fleet, step } from './fleet.testutil';
import { FleetCardActive } from './FleetCardActive';
import { FleetCardDone } from './FleetCardDone';
import { FleetCardFailed } from './FleetCardFailed';
import { ApprovalAsk, FleetCardNeedsYou, QuestionAsk } from './FleetCardNeedsYou';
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
    expect(render('ask').actions).toEqual(['Answer in session']);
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

describe('a card that needs you', () => {
  const ask: PermissionAsk = {
    toolName: 'Bash',
    summary: `git push origin ${'x'.repeat(200)}`,
    inputJson: '{}',
    cwd: '/r',
    pattern: 'Bash(git push:*)',
    patternLabel: 'git push (any arguments)',
  };
  const approval = (blockId: string, over: Partial<PermissionAsk> = {}) =>
    renderToStaticMarkup(createElement(ApprovalAsk, { child: child('c2', 'awaiting_approval', { agentRuntime: 'claude-code' }), task: 'Port the fix', parked: { blockId, ask: { ...ask, ...over } } }));
  const decisions = (html: string) => [...html.matchAll(/<button[^>]*class="btn[^>]*>([^<]*)/g)].map((m) => ({ label: m[1], off: m[0].includes('disabled=""') }));

  it('an approval carries the task, the whole command, then Open, Deny, Allow', () => {
    const html = approval('b1');
    expect(html).toContain('Port the fix');
    expect(html).toContain(ask.summary);
    expect(decisions(html)).toEqual([
      { label: 'Open', off: false },
      { label: 'Deny', off: false },
      { label: 'Allow', off: false },
    ]);
  });

  it('says why a hook asks, as the roster does', () => {
    expect(approval('b1', { decisionReason: 'protected branch' })).toContain('protected branch');
  });

  it('a decision already sent, from anywhere, disables Deny and Allow', async () => {
    const meta = child('c2', 'awaiting_approval', { agentRuntime: 'claude-code' });
    let answer!: (r: { ok: false; error: AppError }) => void;
    const sent = submitRequestReply(meta, 'b2', () => new Promise((resolve) => { answer = resolve; }));
    expect(decisions(approval('b2')).map((d) => d.off)).toEqual([false, true, true]);
    answer({ ok: false, error: { code: 'INTERNAL', message: 'no' } as AppError });
    await sent;
    expect(decisions(approval('b2')).map((d) => d.off)).toEqual([false, false, false]);
  });

  it('a question carries its text, or says one was asked', () => {
    const question = (text: string | null) => renderToStaticMarkup(createElement(QuestionAsk, { childId: 'c2', text }));
    expect(question('Which base branch?')).toContain('Which base branch?');
    expect(question(null)).toContain('Asked you a question.');
  });

  it('is what a finished step becomes when its session asks again', () => {
    const [card] = fleetCards(fleet([step(1, 'a', 'done', { sessionId: 'c1' })]), [child('c1', 'awaiting_input')]);
    expect(card).toMatchObject({ kind: 'needsYou', ask: 'question' });
  });
});
