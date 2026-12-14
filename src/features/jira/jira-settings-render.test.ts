// jira-multi-account FR-36–FR-40 (MJ-6, FRAN-99): what Settings › Jira draws with one account, with
// several, and with two projects of the same key.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { JiraConnection, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import JiraAccounts, { type AccountPanel } from './JiraAccounts';
import JiraMappings from './JiraMappings';
import JiraWrites from './JiraWrites';
import { mappingId } from './jira-settings';
import { countKey, type RowCommit } from './jira-settings-queries';

const conn = (id: string, over: Partial<JiraConnection> = {}): JiraConnection => ({ id, label: id, site: `${id.toLowerCase()}.atlassian.net`, email: `me@${id.toLowerCase()}`, state: 'connected', transport: 'rest', checkedAt: 1, tokenSavedAt: 1, ...over });
const acme = conn('Acme');
const nw = conn('Northwind');
const projects = [{ id: 'p1', name: 'site', root: '/code/site' }, { id: 'p2', name: 'docs', root: '/code/docs' }] as ProjectMeta[];
const web = { connectionId: 'Acme', jiraProjectKey: 'WEB', projectId: 'p1' };
const web2 = { connectionId: 'Northwind', jiraProjectKey: 'WEB', projectId: 'p2' };
const settings = (mappings: JiraSettings['mappings']): JiraSettings => ({
  enabled: true,
  mappings,
  jql: 'assignee = currentUser()',
  branchTemplate: '',
  sessionNameTemplate: '',
  writes: { startTransition: true, handBackTransition: true, handBackComment: true, worklog: false },
  connections: [],
});
const nothing = () => {};

const accounts = (connections: JiraConnection[], over: { panel?: AccountPanel; secondAccount?: boolean } = {}) =>
  renderToStaticMarkup(createElement(JiraAccounts, { settings: settings([web]), connections, projects, now: 1, panel: null, onPanel: nothing, ...over }));

describe('JiraAccounts', () => {
  it('one account: no name, no list words, and no second one until it is ready', () => {
    const html = accounts([acme]);
    expect(html).toContain('Connected as you');
    expect(html).not.toContain('Acme');
    expect(html).not.toContain('Accounts');
    expect(html).not.toContain('Add a Jira account');
    expect(accounts([acme], { secondAccount: true })).toContain('Add a Jira account');
  });
  it('several: each with its name; one in error says it alone', () => {
    const html = accounts([acme, conn('Northwind', { state: 'signed-out' })]);
    expect(html.match(/Jira refused the saved token/g)).toHaveLength(1);
    expect(html).toContain('connected as you');
    expect(html).toContain('Replace token');
  });
  it('none: the form is there, without a name or a way out', () => {
    const html = accounts([]);
    expect(html).toContain('API token');
    expect(html).not.toContain('>Name<');
    expect(html).not.toContain('Cancel');
  });
  it('a known account keeps its site and email when its token is replaced', () => {
    const html = accounts([acme, nw], { panel: { kind: 'token', id: 'Acme' } });
    expect(html).toContain('Replace the token for Acme');
    expect(html.match(/readOnly=""/gi)).toHaveLength(2);
    expect(html).toMatch(/type="password"[^>]*value=""/);
  });
});

describe('JiraMappings', () => {
  const render = (connections: JiraConnection[], mappings: JiraSettings['mappings'], over: { open?: string; commits?: Record<string, RowCommit> } = {}) =>
    renderToStaticMarkup(
      createElement(JiraMappings, {
        settings: settings(mappings),
        connections,
        projects,
        home: '/home',
        names: { Acme: [{ key: 'WEB', name: 'Website' }] },
        counts: { [countKey(web, 'assignee = currentUser()')]: { kind: 'count', total: 3, truncated: false } },
        commits: {},
        open: null,
        onOpen: nothing,
        error: null,
        onSave: nothing,
        onQuery: nothing,
        ...over,
      }),
    );

  it('one account: no Account column, the folder beside the project', () => {
    const html = render([acme], [web]);
    expect(html).not.toContain('>Account<');
    expect(html).not.toContain('Acme');
    expect(html).toContain('/code/site');
    expect(html).toContain('Default · 3 results');
  });
  it('several: the account of each row', () => {
    const html = render([acme, nw], [web, web2]);
    expect(html).toContain('>Account<');
    expect(html).toContain('aria-label="WEB, Acme"');
    expect(html).toContain('aria-label="WEB, Northwind"');
  });
  it('a wrong query marks its own row, not the other project of the same key', () => {
    const commits: Record<string, RowCommit> = { [mappingId(web2)]: { kind: 'refused', message: 'No field sprnt' } };
    const wrong = render([acme, nw], [web, web2], { open: mappingId(web2), commits });
    expect(wrong.match(/No field sprnt/g)).toHaveLength(1);
    expect(wrong.indexOf('No field sprnt')).toBeGreaterThan(wrong.indexOf('WEB, Northwind'));
    expect(wrong).toContain('not saved');
    expect(render([acme, nw], [web, web2], { open: mappingId(web), commits })).not.toContain('No field sprnt');
  });
});

describe('JiraWrites', () => {
  const render = (connections: JiraConnection[]) =>
    renderToStaticMarkup(createElement(JiraWrites, { settings: settings([web, web2]), connections, statuses: null, error: null, onSave: nothing, onOptions: nothing }));
  it('the statuses sit here with one account, and with each account when there are several', () => {
    expect(render([acme])).toContain('pick a status');
    const html = render([acme, nw]);
    expect(html).not.toContain('<select');
    expect(html).toContain('off for Acme, Northwind until one is picked');
  });
});
