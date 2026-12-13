// jira-multi-account FR-48 (MJ-8, FRAN-101) — which account a ticket's surfaces name, and what they
// say when that account cannot be used.

import { describe, expect, it } from 'vitest';
import type { JiraConnection, JiraProjectMapping, JiraSettings } from '../../../contract/jira-tickets';
import { accountBlocks, accountOfError, commentSub, footLine, ticketAccount, type TicketAccount } from './ticket-account';

const ACME = 'acme.atlassian.net';
const CLIENT = 'client-b.atlassian.net';
const conn = (id: string, site: string, over: Partial<JiraConnection> = {}): JiraConnection => ({
  id,
  label: id === 'a' ? 'Acme' : 'Client B',
  state: 'connected',
  transport: 'rest',
  site,
  email: `${id}@example.com`,
  tokenSavedAt: 1,
  user: { accountId: id, displayName: 'Antoine G.' },
  checkedAt: 1,
  ...over,
});
const map = (connectionId: string, jiraProjectKey: string): JiraProjectMapping => ({ connectionId, jiraProjectKey, projectId: `p-${connectionId}` });
const settings = (mappings: JiraProjectMapping[], enabled = true): JiraSettings => ({
  enabled,
  mappings,
  jql: '',
  branchTemplate: '{key}',
  sessionNameTemplate: '{slug}',
  writes: { startTransition: true, handBackTransition: true, handBackComment: true, worklog: false },
  connections: [],
});
const both = settings([map('a', 'WEB'), map('b', 'WEB')]);
const A = conn('a', ACME);
const B = conn('b', CLIENT);
const of = (s: JiraSettings, all: JiraConnection[] | null, site: string | undefined, key = 'WEB-12'): TicketAccount => ticketAccount(s, all, { site, key });

describe('the account a ticket is read and written with', () => {
  it('is told by its site, for two tickets of the same key', () => {
    expect(of(both, [A, B], ACME)).toMatchObject({ name: 'Acme', site: ACME, postedAs: 'Antoine G. · Acme', problem: null });
    expect(of(both, [A, B], CLIENT)).toMatchObject({ name: 'Client B', site: CLIENT, postedAs: 'Antoine G. · Client B', problem: null });
  });

  it('has no name with one account: nothing is added', () => {
    const only = of(both, [A], ACME);
    expect(only).toMatchObject({ name: null, postedAs: null, problem: null });
    expect(commentSub(only)).toBe('Previewed below; posted as you, not as a bot');
    expect(footLine(only)).toBe('Suggested once every criterion is ticked.');
  });

  it('counts the accounts in any state, so the name does not come and go', () => {
    const off = conn('b', CLIENT, { state: 'signed-out', tokenSavedAt: undefined, user: undefined });
    expect(of(both, [A, off], ACME).name).toBe('Acme');
  });

  it('says who writes, on the comment and under Hand back', () => {
    const two = of(both, [A, B], ACME);
    expect(commentSub(two)).toBe('Previewed below; posted as Antoine G. · Acme');
    expect(footLine(two)).toBe('Suggested once every criterion is ticked. Posts to Jira as Antoine G. · Acme.');
    // Not probed yet: the account, without a user.
    const checking = of(both, [A, conn('b', CLIENT, { state: 'checking', user: undefined })], CLIENT);
    expect(checking).toMatchObject({ postedAs: 'Client B', problem: null });
  });

  it('says nothing until the accounts are known, nor with Jira off', () => {
    for (const a of [of(both, null, ACME), of(settings([], false), [A, B], ACME)]) {
      expect(a).toEqual({ name: null, site: ACME, postedAs: null, problem: null, connection: null });
    }
  });
});

describe('an account that cannot be used is named, with a way to Settings', () => {
  const broken = (over: Partial<JiraConnection>) => of(both, [A, conn('b', CLIENT, { user: undefined, ...over })], CLIENT);

  it('a refused token', () => {
    const a = broken({ state: 'signed-out' });
    expect(a.problem).toEqual({ kind: 'refused', text: 'Client B: Jira refused the saved token.', action: { to: 'settings', label: 'Reconnect Client B' } });
    expect(accountBlocks(a)).toBe('Client B: Jira refused the saved token.');
    expect(footLine(a)).toBe('Suggested once every criterion is ticked.');
  });

  it('a disconnected account', () => {
    const a = broken({ state: 'signed-out', tokenSavedAt: undefined });
    expect(a.problem).toEqual({ kind: 'disconnected', text: 'Client B is disconnected.', action: { to: 'settings', label: 'Reconnect Client B' } });
  });

  it('an unreachable site: said, but a write may be tried', () => {
    const a = broken({ state: 'error' });
    expect(a.problem).toEqual({ kind: 'unreachable', text: `Client B: couldn't reach ${CLIENT}.`, action: { to: 'retry', label: 'Retry' } });
    expect(accountBlocks(a)).toBeNull();
  });

  it('a removed account — and the other account of the site does not take over', () => {
    const second = conn('b2', CLIENT);
    const a = of(settings([map('a', 'WEB')]), [A, second], CLIENT);
    expect(a).toMatchObject({ name: 'No account', site: CLIENT, postedAs: null });
    expect(a.problem).toEqual({ kind: 'none', text: `No Jira account covers WEB on ${CLIENT}.`, action: { to: 'settings', label: 'Open Settings › Jira' } });
    expect(accountBlocks(a)).toBe(`No Jira account covers WEB on ${CLIENT}.`);
    // Also when the account left is the only one, on another site.
    expect(of(settings([map('a', 'WEB')]), [A], CLIENT).problem?.text).toBe(`No Jira account covers WEB on ${CLIENT}.`);
  });

  it('a ticket whose site is unknown has no account to reconnect', () => {
    expect(of(both, [A, B], undefined).problem).toEqual({ kind: 'none', text: 'The Jira site of this ticket is unknown.', action: null });
  });

  it('with one account, the words stay those of today, and the link is there', () => {
    expect(of(both, [conn('a', ACME, { state: 'signed-out' })], ACME).problem).toEqual({
      kind: 'refused',
      text: 'Jira refused the saved token.',
      action: { to: 'settings', label: 'Reconnect' },
    });
    expect(of(settings([]), [A], ACME).problem).toEqual({
      kind: 'unmapped',
      text: 'WEB is no longer mapped — Settings › Jira',
      action: { to: 'settings', label: 'Open Settings › Jira' },
    });
  });
});

describe("the Ticket tab's line when its read of Jira failed", () => {
  const err = (code: string, detail?: object) => ({ code, message: 'x', detail }) as never;

  it('names the account when there are several', () => {
    const a = of(both, [A, B], CLIENT);
    // The read was refused before the account's own state says so.
    expect(accountOfError(a, err('JIRA_NOT_CONNECTED'), 'WEB-12')).toEqual({ text: 'Client B: Jira refused the saved token.', action: { to: 'settings', label: 'Reconnect Client B' } });
    expect(accountOfError(a, err('JIRA_UNREACHABLE'), 'WEB-12')).toEqual({ text: `Client B: couldn't reach ${CLIENT}.`, action: { to: 'retry', label: 'Retry' } });
    expect(accountOfError(a, err('JIRA_TICKET_NOT_FOUND'), 'WEB-12')?.text).toBe('WEB-12 no longer exists in Jira (or you lost access).');
    // Read once, then the account was removed while the tab is open.
    const gone = of(settings([map('a', 'WEB')]), [A], CLIENT);
    expect(accountOfError(gone, null, 'WEB-12')?.text).toBe(`No Jira account covers WEB on ${CLIENT}.`);
  });

  it("keeps today's line with one account, plus the link", () => {
    const a = of(both, [A], ACME);
    expect(accountOfError(a, null, 'WEB-12')).toBeNull();
    expect(accountOfError(a, err('JIRA_NOT_CONNECTED'), 'WEB-12')).toEqual({ text: 'Not refreshed — Jira is not connected.', action: { to: 'settings', label: 'Reconnect' } });
    expect(accountOfError(a, err('JIRA_UNREACHABLE'), 'WEB-12')).toEqual({ text: "Not refreshed — couldn't reach Jira.", action: { to: 'retry', label: 'Retry' } });
    expect(accountOfError(a, err('JIRA_PROJECT_NOT_MAPPED'), 'WEB-12')?.action).toEqual({ to: 'settings', label: 'Open Settings › Jira' });
    expect(accountOfError(of(settings([], false), null, undefined), err('JIRA_PROJECT_NOT_MAPPED'), 'WEB-12')).toEqual({ text: 'The Jira site of this ticket is unknown.', action: null });
    // Jira turned off in Francois: nothing to reconnect.
    expect(accountOfError(a, err('JIRA_NOT_CONNECTED', { disabled: true }), 'WEB-12')?.action).toBeNull();
  });
});
