// jira-multi-account FR-36, FR-39, FR-40 (MJ-6, FRAN-99): the accounts of Settings › Jira.
import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { JiraConnection, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { accountRow, accountsLine, canAddAccount, connectProblem, EMPTY_DRAFT, labelProblem, opensByDefault, removalOf, settingsSummary, submission, transitionLine, withoutLabel } from './jira-settings-accounts';

const conn = (id: string, over: Partial<JiraConnection> = {}): JiraConnection => ({
  id,
  label: id,
  state: 'connected',
  transport: 'rest',
  site: `${id.toLowerCase()}.atlassian.net`,
  email: `me@${id.toLowerCase()}.io`,
  tokenSavedAt: new Date(2026, 11, 10, 12).getTime(),
  user: { accountId: 'u', displayName: 'Antoine G.' },
  checkedAt: 0,
  ...over,
});
const acme = conn('Acme');
const nw = conn('Northwind');
const now = 120_000;
const row = (c: JiraConnection, over: Partial<Parameters<typeof accountRow>[1]> = {}) => accountRow(c, { several: true, now, testing: false, mapped: 2, ...over });

describe('canAddAccount (FR-1, FR-40)', () => {
  it('follows the first account, up to ten', () => {
    expect(canAddAccount(0)).toBe(false);
    expect(canAddAccount(1)).toBe(true);
    expect(canAddAccount(9)).toBe(true);
    expect(canAddAccount(10)).toBe(false);
  });
});

describe('accountRow', () => {
  it('connected: name, site, who and when; Test, and the rest behind the menu', () => {
    expect(row(acme)).toEqual({
      tone: 'ok',
      title: 'Acme',
      site: 'acme.atlassian.net',
      detail: 'me@acme.io · connected as Antoine G. · checked 2 min ago',
      primary: { action: 'test', label: 'Test', disabled: false },
      menu: ['rename', 'replaceToken', 'disconnect', 'remove'],
    });
  });
  it('checking, or being tested: Testing…, nothing known', () => {
    for (const v of [row(conn('Acme', { state: 'checking' })), row(acme, { testing: true })]) {
      expect(v).toMatchObject({ tone: 'off', detail: 'me@acme.io · checking…', primary: { label: 'Testing…', disabled: true } });
    }
  });
  it('refused: the token is the next thing to change', () => {
    const v = row(conn('Acme', { state: 'signed-out' }));
    expect(v).toMatchObject({ tone: 'bad', detail: 'me@acme.io · Jira refused the saved token · checked 2 min ago', primary: { action: 'replaceToken', label: 'Replace token' } });
    expect(v.menu).toEqual(['test', 'rename', 'disconnect', 'remove']);
  });
  it('unreachable: Test again', () => {
    expect(row(conn('Acme', { state: 'error' }))).toMatchObject({ tone: 'bad', detail: "me@acme.io · couldn't reach Jira · checked 2 min ago", primary: { action: 'test' } });
  });
  it('disconnected: nothing to test or to replace, its projects are kept', () => {
    const out = conn('Acme', { state: 'signed-out', tokenSavedAt: undefined });
    expect(row(out)).toMatchObject({ tone: 'off', detail: 'me@acme.io · no token saved · its 2 projects are kept', primary: { action: 'reconnect', label: 'Reconnect' } });
    expect(row(out).menu).toEqual(['rename', 'remove']);
    expect(row(out, { mapped: 1 }).detail).toContain('its project is kept');
    expect(row(out, { mapped: 0 }).detail).toBe('me@acme.io · no token saved');
  });
  it('one account: reads as it always did, with no name and nothing to rename', () => {
    const v = row(acme, { several: false });
    expect(v).toMatchObject({ title: 'Connected as Antoine G.', site: null, detail: 'acme.atlassian.net · me@acme.io · token saved 2026-12-10 · checked 2 min ago' });
    expect(v.menu).toEqual(['replaceToken', 'disconnect', 'remove']);
    const down = row(conn('Acme', { state: 'error', error: { code: 'JIRA_UNREACHABLE', message: 'Acme: no answer' } }), { several: false });
    expect(down).toMatchObject({ title: "Couldn't reach Jira", detail: 'no answer · checked 2 min ago' });
  });
});

describe('accountsLine (the title line)', () => {
  it('counts the accounts, then what they need', () => {
    const refused = conn('S', { state: 'signed-out' });
    expect(accountsLine([acme, nw])).toBe('2 accounts');
    expect(accountsLine([acme, nw, refused])).toBe('3 accounts · 1 needs a new token');
    expect(accountsLine([acme, refused, refused])).toBe('3 accounts · 2 need a new token');
    expect(accountsLine([acme, conn('D', { state: 'signed-out', tokenSavedAt: undefined }), conn('E', { state: 'error' })])).toBe('3 accounts · 1 disconnected · 1 unreachable');
  });
});

describe('the connect form (FR-36)', () => {
  it('the token leaves with the submit, and the rest stays', () => {
    const draft = { label: ' Northwind ', site: ' northwind ', email: ' me@northwind.io ', token: ' secret ' };
    const { input, cleared } = submission(draft, null);
    expect(input).toEqual({ label: 'Northwind', site: 'northwind', email: 'me@northwind.io', token: 'secret' });
    expect(cleared).toEqual({ ...draft, token: '' });
    expect(JSON.stringify(cleared)).not.toContain('secret');
  });
  it('an empty name is left to the core, and a known account is told by its id', () => {
    expect(submission({ ...EMPTY_DRAFT, site: 'a', email: 'b', token: 'c' }, null).input).toEqual({ site: 'a', email: 'b', token: 'c' });
    expect(submission({ label: 'x', site: 'a', email: 'b', token: 'c' }, 'id-1').input).toEqual({ connectionId: 'id-1', site: 'a', email: 'b', token: 'c' });
  });
  it('says which field was wrong', () => {
    const at = (code: 'JIRA_NOT_CONNECTED' | 'JIRA_UNREACHABLE' | 'INVALID_INPUT' | 'INTERNAL', detail?: object) => connectProblem({ code, message: 'm', detail }, 'acme');
    expect(at('JIRA_NOT_CONNECTED')).toEqual({ field: 'token', message: 'acme refused this email and token. Nothing was saved.' });
    // The core's cause is shown, not swallowed: a status, a rate limit, a transport kind.
    expect(at('JIRA_UNREACHABLE')).toEqual({ field: 'site', message: 'm' });
    expect(connectProblem({ code: 'JIRA_UNREACHABLE', message: 'acme answered HTTP 503.' }, 'acme').message).toBe('acme answered HTTP 503.');
    expect(connectProblem({ code: 'JIRA_UNREACHABLE', message: ' ' }, 'acme').message).toBe("Couldn't reach acme.");
    expect(at('INVALID_INPUT', { field: 'label' })).toEqual({ field: 'label', message: 'm' });
    expect(at('INTERNAL')).toEqual({ field: null, message: 'm' });
  });
});

describe('labelProblem (FR-4)', () => {
  it('refuses an empty, long or taken name; its own in another case is free', () => {
    expect(labelProblem('  ', 'Acme', [acme, nw])).toBe('The name cannot be empty.');
    expect(labelProblem('x'.repeat(61), 'Acme', [acme, nw])).toBe('The name is at most 60 characters.');
    expect(labelProblem('northWIND', 'Acme', [acme, nw])).toBe('Another account is already called Northwind.');
    expect(labelProblem('ACME', 'Acme', [acme, nw])).toBeNull();
  });
});

describe('withoutLabel', () => {
  it('drops the name the core puts first, only there', () => {
    expect(withoutLabel('Acme: no answer', acme)).toBe('no answer');
    expect(withoutLabel('no answer from Acme: x', acme)).toBe('no answer from Acme: x');
  });
});

describe('removalOf (Remove…)', () => {
  const project = (id: string, name: string) => ({ id, name }) as ProjectMeta;
  const settings = (n: number): JiraSettings =>
    ({
      mappings: [
        { connectionId: 'Acme', jiraProjectKey: 'ORB', projectId: 'p1' },
        ...Array.from({ length: n }, (_, i) => ({ connectionId: 'Northwind', jiraProjectKey: `N${i}`, projectId: 'p1', ...(i === 0 ? { jql: 'x' } : {}) })),
      ],
    }) as unknown as JiraSettings;
  const session = (site: string, key: string) => ({ ticket: { id: '1', key, site } }) as SessionMeta;
  const of = (n: number, sessions: SessionMeta[] = [], several = true) =>
    removalOf(nw, { settings: settings(n), connections: [acme, nw], projects: [project('p1', 'infra')], names: [{ key: 'N0', name: 'Platform' }], sessions, several });

  it('names the account, the number of mappings, and each of them', () => {
    const r = of(2);
    expect(r.title).toBe('Remove Northwind? 2 mappings are deleted. Sessions stay.');
    expect(r.confirm).toBe('Remove and delete 2 mappings');
    expect(r.rows).toEqual([
      { key: 'N0', text: 'Platform → infra · its own query' },
      { key: 'N1', text: 'infra · default query' },
    ]);
  });
  it('reads right with one, none and many', () => {
    expect(of(1)).toMatchObject({ title: 'Remove Northwind? 1 mapping is deleted. Sessions stay.', confirm: 'Remove and delete 1 mapping' });
    expect(of(0)).toMatchObject({ title: 'Remove Northwind? No mapping is deleted. Sessions stay.', confirm: 'Remove account', rows: [], more: 0 });
    expect(of(10)).toMatchObject({ more: 4 });
    expect(of(10).rows).toHaveLength(6);
    expect(of(1, [], false).title).toContain('Remove northwind.atlassian.net?');
  });
  it('counts the sessions on its tickets, not those of the same key elsewhere', () => {
    const r = of(1, [session('northwind.atlassian.net', 'N0-1'), session('northwind.atlassian.net', 'N0-2'), session('acme.atlassian.net', 'N0-1')]);
    expect(r.note).toContain('2 sessions keep their ticket and ticked criteria, and no longer read or write Jira.');
    expect(of(1).note).not.toContain('session');
  });
});

describe('the settings of each account (FR-38)', () => {
  const options = (connectionId: string, startStatus: string | null, handBackStatus: string | null) => ({ connectionId, criteriaSource: { kind: 'section' as const, heading: 'x' }, startStatus, handBackStatus });
  const s = {
    mappings: [
      { connectionId: 'Acme', jiraProjectKey: 'ORB', projectId: 'p' },
      { connectionId: 'Northwind', jiraProjectKey: 'NW', projectId: 'p' },
    ],
    connections: [options('Acme', 'In Progress', 'In Review'), options('Northwind', 'En cours', null)],
  } as unknown as JiraSettings;
  const spare = conn('Spare');

  it('folded, a block says its two statuses and why they may be old', () => {
    expect(settingsSummary(s.connections[0], acme)).toBe('In Progress → In Review');
    expect(settingsSummary(s.connections[1], conn('Northwind', { state: 'signed-out' }))).toBe('En cours → pick a status · saved names, token refused');
  });
  it('opens the first, and those that need a status', () => {
    expect(opensByDefault(s, acme, 0)).toBe(true);
    expect(opensByDefault(s, nw, 1)).toBe(true);
    expect(opensByDefault(s, acme, 1)).toBe(false);
    expect(opensByDefault(s, spare, 2)).toBe(false);
  });
  it('a write names the accounts that cannot make it', () => {
    expect(transitionLine(s, [acme, nw, spare], 'startStatus', 'unticked per ticket')).toEqual({ text: "To its account's status — unticked per ticket", possible: true });
    expect(transitionLine(s, [acme, nw, spare], 'handBackStatus', 'x').text).toBe("To its account's status — off for Northwind until one is picked");
    expect(transitionLine(s, [nw], 'handBackStatus', 'x').possible).toBe(false);
  });
});
