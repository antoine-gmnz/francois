// jira-cohorte-bridge FR-20b (JI-11) — the CP4 proposal's attention line and its one notice per move.
import { describe, expect, it } from 'vitest';
import type { Cp4Proposal, Cp4State } from '../../../contract/jira-cohorte-bridge';
import type { JiraEvent } from '../../../contract/jira-tickets';
import { cp4RosterLine, firstName } from '../cohorte/cp4-jira-card';
import { cp4NoticeFor, cp4NoticeKey, otherMoveLine } from './cp4';

const proposal: Cp4Proposal = {
  site: 'acme.atlassian.net', ticketId: '10042', key: 'ORB-412', cohorteId: 'orb-412-oauth', root: '/r', verdict: 'ok',
  movedTo: 'Done', by: { accountId: 'a1', displayName: 'Léa M.' }, at: 100,
};
const ev = (p: Cp4Proposal | null): Extract<JiraEvent, { type: 'cp4.proposal' }> => ({ type: 'cp4.proposal', site: 'acme.atlassian.net', ticketId: '10042', proposal: p });
const state = (p: Cp4Proposal | null): Cp4State => ({ site: 'acme.atlassian.net', ticketId: '10042', key: 'ORB-412', proposal: p });

describe('words', () => {
  it('first name of the reporter, and the two roster lines', () => {
    expect(firstName('Léa M.')).toBe('Léa');
    expect(firstName('  ')).toBe('the requester');
    expect(cp4RosterLine(proposal)).toBe('CP4 · Léa accepted in Jira — confirm');
    expect(cp4RosterLine({ ...proposal, verdict: 'not-quite', movedTo: 'In Progress' })).toBe('CP4 · Léa reopened it in Jira');
  });

  it('notes a move by someone else', () => {
    expect(otherMoveLine({ movedTo: 'Done', by: { accountId: 'b', displayName: 'Sam K.' }, at: 1 })).toBe('moved to Done by Sam K. — not the requester');
  });
});

describe('cp4NoticeFor — once per move', () => {
  it('keys a move on ticket + time + verdict', () => {
    expect(cp4NoticeKey(proposal)).toBe('acme.atlassian.net/10042\u0000100\u0000ok');
  });

  it('notifies a new move once; a later comment on the same move updates without notifying', () => {
    const seen = new Set<string>();
    const n = cp4NoticeFor(ev(proposal), undefined, seen);
    expect(n).toEqual({ body: 'CP4 · Léa accepted ORB-412 in Jira — confirm', uid: 'acme.atlassian.net/10042' });
    const commented = { ...proposal, comment: { body: 'Works!', at: 150 } };
    expect(cp4NoticeFor(ev(commented), state(proposal), seen)).toBeNull();
  });

  it('the same move on a homonym of another site notifies too', () => {
    const seen = new Set<string>();
    cp4NoticeFor(ev(proposal), undefined, seen);
    const b = { ...proposal, site: 'client-b.atlassian.net' };
    expect(cp4NoticeFor({ ...ev(b), site: b.site }, undefined, seen)?.uid).toBe('client-b.atlassian.net/10042');
  });

  it('a withdrawal never notifies, and the same move coming back stays silent', () => {
    const seen = new Set<string>();
    cp4NoticeFor(ev(proposal), undefined, seen);
    expect(cp4NoticeFor(ev(null), state(proposal), seen)).toBeNull();
    expect(cp4NoticeFor(ev(proposal), undefined, seen)).toBeNull();
  });

  it('a new move (reopened) notifies again', () => {
    const seen = new Set<string>();
    cp4NoticeFor(ev(proposal), undefined, seen);
    const back = { ...proposal, verdict: 'not-quite' as const, movedTo: 'In Progress', at: 200 };
    expect(cp4NoticeFor(ev(back), state(proposal), seen)?.body).toBe('CP4 · Léa reopened ORB-412 in Jira');
  });

  it('a proposal already held before the event (the initial fetch) is not notified', () => {
    const seen = new Set<string>();
    expect(cp4NoticeFor(ev({ ...proposal, comment: { body: 'x', at: 1 } }), state(proposal), seen)).toBeNull();
  });
});
