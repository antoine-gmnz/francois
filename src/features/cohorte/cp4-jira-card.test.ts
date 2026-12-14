// jira-cohorte-bridge FR-20c (JI-11) — the CP4 card when the requester answered in Jira.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cp4Proposal, Cp4State } from '../../../contract/jira-cohorte-bridge';

const invoked: string[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string) => {
    invoked.push(cmd);
    return Promise.resolve({ ok: true, data: null });
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

const proposal: Cp4Proposal = {
  site: 'acme.atlassian.net', ticketId: '10042', key: 'ORB-412', cohorteId: 'orb-412-oauth', root: 'D:\\code\\orbit', verdict: 'ok',
  movedTo: 'Done', by: { accountId: 'a1', displayName: 'Léa M.' }, at: 100,
  comment: { body: 'Tried it twice — works. Thanks!', at: 90 },
};

beforeEach(() => {
  invoked.length = 0;
});

describe('cp4JiraCard', () => {
  it('leads with the proposed verdict: ok → It is what she asked for', async () => {
    const { cp4JiraCard } = await import('./cp4-jira-card');
    const card = cp4JiraCard(proposal);
    expect(card.label).toBe('CP4 · ACCEPTANCE — FROM JIRA');
    expect(card.moved).toBe('Léa M. moved ORB-412 to Done in Jira');
    expect(card.actions.map((a) => [a.verdict, a.label, a.tier])).toEqual([
      ['ok', 'It is what she asked for', 'primary'],
      ['not-quite', 'Not quite…', 'secondary'],
    ]);
    expect(card.quoteLabel).toBe("Quote Léa's comment");
    expect(card.comment).toEqual({ head: 'Léa M. · on ORB-412', body: 'Tried it twice — works. Thanks!', at: 90 });
  });

  it('leads with Not quite… when she reopened it', async () => {
    const { cp4JiraCard } = await import('./cp4-jira-card');
    const card = cp4JiraCard({ ...proposal, verdict: 'not-quite', movedTo: 'In Progress' });
    expect(card.actions.map((a) => a.verdict)).toEqual(['not-quite', 'ok']);
    expect(card.actions[0].tier).toBe('primary');
    expect(card.moved).toBe('Léa M. moved ORB-412 to In Progress in Jira');
  });

  it('has no quote without a comment, and the note starts empty either way', async () => {
    const { cp4JiraCard, CP4_NOTE_START } = await import('./cp4-jira-card');
    const { comment: _c, ...bare } = proposal;
    expect(cp4JiraCard(bare).quoteLabel).toBeNull();
    expect(cp4JiraCard(bare).comment).toBeNull();
    expect(CP4_NOTE_START).toBe('');
  });

  it('building the card or receiving a proposal runs no cohorte command', async () => {
    const { cp4JiraCard } = await import('./cp4-jira-card');
    const { useJiraStore } = await import('../../lib/jiraStore');
    cp4JiraCard(proposal);
    useJiraStore.getState().applyEvent({ type: 'cp4.proposal', site: 'acme.atlassian.net', ticketId: '10042', proposal });
    await new Promise((r) => setTimeout(r, 0));
    expect(invoked).toEqual([]);
  });
});

describe('quote', () => {
  it('produces the exact attributed text', async () => {
    const { quoteComment } = await import('./cp4-jira-card');
    expect(quoteComment(proposal)).toBe('"Tried it twice — works. Thanks!" — Léa M. in Jira (ORB-412)');
  });

  it('fills an empty note, appends to a typed one, and stays editable text', async () => {
    const { withQuote, quoteComment } = await import('./cp4-jira-card');
    const q = quoteComment(proposal) as string;
    expect(withQuote('', q)).toBe(q);
    expect(withQuote('  ', q)).toBe(q);
    expect(withQuote('Checked on staging.', q)).toBe(`Checked on staging.\n${q}`);
    const edited = withQuote('', q).replace('Thanks!', 'Thanks');
    expect(edited).toContain('Thanks"');
  });
});

describe('acceptDecision', () => {
  it('carries the note only when it is not blank', async () => {
    const { acceptDecision } = await import('./cp4-jira-card');
    expect(acceptDecision('orb-412-oauth', 'ok', '')).toEqual({ kind: 'accept', ticket: 'orb-412-oauth', verdict: 'ok' });
    expect(acceptDecision('orb-412-oauth', 'ok', '  \n ')).toEqual({ kind: 'accept', ticket: 'orb-412-oauth', verdict: 'ok' });
    expect(acceptDecision('orb-412-oauth', 'not-quite', ' Fix the copy. ')).toEqual({ kind: 'accept', ticket: 'orb-412-oauth', verdict: 'not-quite', note: 'Fix the copy.' });
  });

  it('heads the strip with Record CP4 as <accepted|not quite>? Type yes', async () => {
    const { recordPrompt } = await import('./cp4-jira-card');
    expect(recordPrompt({ kind: 'accept', ticket: 't', verdict: 'ok' })).toBe('Record CP4 as accepted? Type yes');
    expect(recordPrompt({ kind: 'accept', ticket: 't', verdict: 'not-quite' })).toBe('Record CP4 as not quite? Type yes');
    expect(recordPrompt({ kind: 'merge', ticket: 't' })).toBeNull();
  });
});

describe('proposalFor', () => {
  it('finds the held proposal by cohorte id and root (paths compared loosely)', async () => {
    const { proposalFor } = await import('./cp4-jira-card');
    const cp4: Record<string, Cp4State> = {
      'acme.atlassian.net/10042': { site: 'acme.atlassian.net', ticketId: '10042', key: 'ORB-412', proposal },
      'acme.atlassian.net/9': { site: 'acme.atlassian.net', ticketId: '9', key: 'ORB-9', proposal: null },
    };
    expect(proposalFor(cp4, 'D:/code/orbit', 'orb-412-oauth')).toBe(proposal);
    expect(proposalFor(cp4, 'D:/code/other', 'orb-412-oauth')).toBeNull();
    expect(proposalFor(cp4, 'D:/code/orbit', 'orb-9')).toBeNull();
  });
});

describe('cp4Asks (FR-20b)', () => {
  const session = (id: string, ticketId?: string, site = 'acme.atlassian.net') => ({ id, ...(ticketId ? { ticket: { id: ticketId, key: 'ORB-412', url: 'u', summary: 's', type: 'Bug', site } } : {}) });
  const held: Cp4State = { site: 'acme.atlassian.net', ticketId: '10042', key: 'ORB-412', proposal };

  it('puts the ticket sessions in NEEDS YOU with the proposal line; nothing without a proposal', async () => {
    const { cp4Asks } = await import('./cp4-jira-card');
    const other = { site: 'acme.atlassian.net', ticketId: '9', key: 'ORB-9', proposal: null, otherMove: { movedTo: 'Done', by: { accountId: 'b', displayName: 'X' }, at: 1 } };
    const asks = cp4Asks([session('s1', '10042'), session('s2'), session('s3', '9')], { 'acme.atlassian.net/10042': held, 'acme.atlassian.net/9': other }, true);
    expect([...asks]).toEqual([['s1', { root: proposal.root, ticket: 'orb-412-oauth', line: 'CP4 · Léa accepted in Jira — confirm' }]]);
  });

  it('a session on the homonym of another site asks nothing', async () => {
    const { cp4Asks } = await import('./cp4-jira-card');
    expect(cp4Asks([session('s1', '10042', 'client-b.atlassian.net')], { 'acme.atlassian.net/10042': held }, true).size).toBe(0);
  });

  it('nothing while the bridge is off', async () => {
    const { cp4Asks } = await import('./cp4-jira-card');
    expect(cp4Asks([session('s1', '10042')], { 'acme.atlassian.net/10042': held }, false).size).toBe(0);
  });
});

describe('jiraCp4Takes', () => {
  it('takes the CP4 card and the action-less kinds, never another checkpoint or a failure', async () => {
    const { jiraCp4Takes } = await import('./cp4-jira-card');
    expect(jiraCp4Takes('cp4', proposal)).toBe(true);
    expect(jiraCp4Takes('none', proposal)).toBe(true);
    expect(jiraCp4Takes('other', proposal)).toBe(true);
    expect(jiraCp4Takes('cp3', proposal)).toBe(false);
    expect(jiraCp4Takes('failed', proposal)).toBe(false);
    expect(jiraCp4Takes('cp4', null)).toBe(false);
  });
});

describe('receiving a proposal through the jira router', () => {
  it('runs no cohorte command (consumeJiraEvent after applyEvent)', async () => {
    vi.doMock('../notifications/notifications', () => ({ notifyDesktop: () => Promise.resolve(), isWindowFocused: () => false }));
    vi.doMock('../notifications/sound', () => ({ playAttentionCue: () => {} }));
    const { consumeJiraEvent } = await import('../jira/cp4-feed');
    const { useJiraStore } = await import('../../lib/jiraStore');
    useJiraStore.setState({ cp4: {} });
    const e = { type: 'cp4.proposal' as const, site: 'acme.atlassian.net', ticketId: '10042', proposal };
    const before = useJiraStore.getState();
    before.applyEvent(e);
    consumeJiraEvent(e, before);
    await new Promise((r) => setTimeout(r, 0));
    expect(invoked.filter((c) => c.startsWith('cohorte_'))).toEqual([]);
  });
});
