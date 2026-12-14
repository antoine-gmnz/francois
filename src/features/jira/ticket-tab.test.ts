// jira-tickets FR-26–FR-29b (JI-7) — the Ticket tab's criteria states, counter and lines.

import { describe, expect, it } from 'vitest';
import type { SessionMeta, TicketRef } from '../../../contract/common';
import type { CriterionState, TicketWork } from '../../../contract/jira-tickets';
import {
  criteriaCounter,
  criterionView,
  handBackSuggested,
  isSuperseded,
  linkedBranches,
  linkedSessions,
  metaLine,
  noCriteriaLine,
  proposalLine,
  pullRequestLine,
  refreshErrorLine,
  reportNotice,
  takeTicketDefault,
} from './ticket-tab';

const ORB: TicketRef = { id: '10042', key: 'ORB-412', url: 'u', summary: 'OAuth', type: 'Bug' };
function session(id: string, over: Partial<SessionMeta> = {}): SessionMeta {
  return { id, name: id, status: 'idle', startedAt: 0, ticket: ORB, ...over } as SessionMeta;
}
function work(criteria: CriterionState[], over: Partial<TicketWork> = {}): TicketWork {
  return { ticketId: '10042', key: 'ORB-412', sessionIds: [], criteria, activeMs: 0, pr: null, lastWrites: [], ...over };
}
const proposal = (met: boolean, evidence = 'auth.ts +34 · test passes') => ({ sessionId: 's1', met, evidence, at: 1 });

describe('criterion states — proposed / confirmed / unchecked', () => {
  it('only a tick confirms; a met proposal is proposed, never checked', () => {
    expect(criterionView({ text: 'a', checked: false })).toBe('unchecked');
    expect(criterionView({ text: 'a', checked: false, proposal: proposal(true) })).toBe('proposed');
    expect(criterionView({ text: 'a', checked: false, proposal: proposal(false) })).toBe('unchecked');
    expect(criterionView({ text: 'a', checked: true })).toBe('confirmed');
    expect(criterionView({ text: 'a', checked: true, proposal: proposal(false) })).toBe('confirmed');
  });

  it('unticking a confirmed criterion with a proposal goes back to proposed', () => {
    expect(criterionView({ text: 'a', checked: false, proposal: proposal(true) })).toBe('proposed');
  });

  it('names the proposing session and its evidence', () => {
    const sessions = [session('s1', { name: 'oauth-state-retry' })];
    expect(proposalLine({ text: 'a', checked: false, proposal: proposal(true) }, sessions)).toEqual({
      by: 'oauth-state-retry',
      text: 'auth.ts +34 · test passes',
    });
    expect(proposalLine({ text: 'a', checked: false, proposal: proposal(false, '') }, [])).toEqual({ by: 'a removed session', text: 'not met' });
    expect(proposalLine({ text: 'a', checked: false }, sessions)).toBeNull();
  });
});

describe('counter and hand back', () => {
  it('counts ticks only — proposals do not count', () => {
    const w = work([
      { text: 'a', checked: true },
      { text: 'b', checked: false, proposal: proposal(true) },
      { text: 'c', checked: false },
    ]);
    expect(criteriaCounter(w)).toBe('1 / 3');
    expect(handBackSuggested(w)).toBe(false);
    expect(criteriaCounter(undefined)).toBe('0 / 0');
  });
  it('suggests hand back once every criterion is ticked, never with none', () => {
    expect(handBackSuggested(work([{ text: 'a', checked: true }, { text: 'b', checked: true }]))).toBe(true);
    expect(handBackSuggested(work([]))).toBe(false);
  });
});

describe('linked', () => {
  it('lists the ticket sessions oldest first with their word, and their branches once', () => {
    const all = [
      session('b', { startedAt: 2, status: 'running', worktree: { branch: 'feat/ORB-412-x-2' } as SessionMeta['worktree'] }),
      session('a', { startedAt: 1, worktree: { branch: 'feat/ORB-412-x' } as SessionMeta['worktree'] }),
      session('c', { startedAt: 3, status: 'done' }),
      session('other', { ticket: undefined }),
      session('homonym', { ticket: { ...ORB, site: 'client-b.atlassian.net' } }),
    ];
    const linked = linkedSessions(all, ORB, 'a');
    expect(linked.map((l) => [l.id, l.label])).toEqual([
      ['a', 'this one'],
      ['b', 'running'],
      ['c', 'done'],
    ]);
    expect(linkedBranches(linked)).toEqual(['feat/ORB-412-x', 'feat/ORB-412-x-2']);
  });
  it('pull request line', () => {
    expect(pullRequestLine(undefined)).toBe('none yet');
    expect(pullRequestLine(work([], { pr: { url: 'u', number: 128, state: 'open' } }))).toBe('#128 · open');
    expect(pullRequestLine(undefined, { number: 7, state: 'draft' })).toBe('#7 · draft');
    expect(pullRequestLine(work([], { pr: { url: 'u', number: 128, state: 'merged' } }), { number: 7, state: 'open' })).toBe('#128 · merged');
  });
});

describe('Jira unreachable — known data plus a "not refreshed" line', () => {
  it('says why the read failed, by code', () => {
    expect(refreshErrorLine({ code: 'JIRA_UNREACHABLE', message: 'x' }, 'ORB-412')).toBe("Not refreshed — couldn't reach Jira.");
    expect(refreshErrorLine({ code: 'JIRA_TICKET_NOT_FOUND', message: 'x' }, 'ORB-412')).toBe(
      'ORB-412 no longer exists in Jira (or you lost access).',
    );
    expect(refreshErrorLine({ code: 'JIRA_PROJECT_NOT_MAPPED', message: 'x' }, 'ORB-412')).toContain('ORB is no longer mapped');
    expect(refreshErrorLine({ code: 'INTERNAL', message: 'boom' }, 'ORB-412')).toBe('Not refreshed — boom');
  });
  it('drops a superseded read', () => {
    expect(isSuperseded({ code: 'INTERNAL', message: '', detail: { superseded: true } })).toBe(true);
    expect(isSuperseded({ code: 'JIRA_UNREACHABLE', message: '' })).toBe(false);
  });
});

describe('small lines', () => {
  it('noCriteriaLine names where it looked', () => {
    expect(noCriteriaLine({ kind: 'section', heading: 'Acceptance criteria' })).toBe('No acceptance criteria found in section "Acceptance criteria".');
    expect(noCriteriaLine({ kind: 'field', fieldId: 'customfield_1' })).toBe('No acceptance criteria found in field customfield_1.');
  });
  it('reportNotice', () => {
    expect(reportNotice(undefined, 's')).toBeNull();
    expect(reportNotice({ state: 'pending' }, 's')).toContain('waiting');
    expect(reportNotice({ state: 'done', count: 2 }, 's')).toBeNull();
    expect(reportNotice({ state: 'done', count: 0 }, 's')).toBe('s proposed nothing.');
    expect(reportNotice({ state: 'failed', reason: 'malformed' }, 's')).toContain('could not be read');
  });
  it('metaLine', () => {
    expect(metaLine('Bug', 'In Progress')).toBe('Bug · In Progress');
    expect(metaLine('Bug', null)).toBe('Bug');
  });
});

describe('takeTicketDefault (FR-29b)', () => {
  it('switches once per ticket session, never for a session without a ticket', () => {
    const seen = new Set<string>();
    expect(takeTicketDefault(seen, 'a', true)).toBe(true);
    expect(takeTicketDefault(seen, 'a', true)).toBe(false);
    expect(takeTicketDefault(seen, 'b', false)).toBe(false);
    expect(takeTicketDefault(seen, null, true)).toBe(false);
  });
});
