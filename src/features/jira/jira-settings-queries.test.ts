// jira-multi-account FR-20, FR-37 (MJ-6, FRAN-99): the mapped projects and the query of each one.
import { describe, expect, it, vi } from 'vitest';
import type { AppError, Result } from '../../../contract/common';
import type { JiraConnection, JiraListData, JiraProjectMapping, JiraSettings, JiraTicketGroup } from '../../../contract/jira-tickets';
import { mappingId } from './jira-settings';
import { accountChoices, commitDefaultQuery, commitRowQuery, countKey, countsToAsk, defaultCount, fieldFigure, orderedMappings, pairProblem, projectsToOffer, queryCell, rowLine, withAnswer, withCounting, type RowCounts, movedRow, withoutCounting, withRowQuery } from './jira-settings-queries';

const conn = (id: string, site: string, over: Partial<JiraConnection> = {}): JiraConnection => ({ id, label: id, site, email: `me@${id}`, state: 'connected', transport: 'rest', checkedAt: 1, tokenSavedAt: 1, ...over });
const acme = conn('Acme', 'acme.atlassian.net');
const support = conn('Support', 'acme.atlassian.net');
const nw = conn('Northwind', 'northwind.atlassian.net');
const ALL = [acme, nw, support];

const map = (connectionId: string | undefined, jiraProjectKey: string, projectId: string, jql?: string): JiraProjectMapping => ({ ...(connectionId && { connectionId }), jiraProjectKey, projectId, ...(jql && { jql }) });
const DEFAULT = 'assignee = currentUser()';
const refs = (...keys: string[]) => keys.map((key) => ({ key, name: key }));
const PROJECTS = [{ id: 'p1', name: 'site' }, { id: 'p2', name: 'docs' }];

const group = (m: JiraProjectMapping, over: Partial<JiraTicketGroup> = {}): JiraTicketGroup => ({ connectionId: m.connectionId!, site: 's', jiraProjectKey: m.jiraProjectKey, tickets: [], total: 0, truncated: false, ...over });
const err = (code: AppError['code'], message = 'x', detail?: object): AppError => ({ code, message, detail });
const BAD = err('JIRA_JQL_INVALID', "Acme: Field 'sprnt' does not exist.", { message: "Field 'sprnt' does not exist." });
const ok = (...groups: JiraTicketGroup[]): Result<JiraListData> => ({ ok: true, data: { groups } });

describe('orderedMappings', () => {
  it('follows the accounts, then the order they were added; one without an account comes last', () => {
    const ms = [map(undefined, 'OLD', 'p1'), map('Northwind', 'NW', 'p1'), map('Acme', 'ORB', 'p1'), map('Acme', 'DOC', 'p2')];
    expect(orderedMappings(ms, ALL).map((m) => m.jiraProjectKey)).toEqual(['ORB', 'DOC', 'NW', 'OLD']);
  });
});

describe('projectsToOffer (Map a Jira project)', () => {
  const mapped = [map('Acme', 'WEB', 'p1')];
  it('never offers what its site already has mapped, through any account', () => {
    expect(projectsToOffer(refs('WEB', 'ORB'), mapped, acme, ALL).map((p) => p.key)).toEqual(['ORB']);
    expect(projectsToOffer(refs('WEB', 'SUP'), mapped, support, ALL).map((p) => p.key)).toEqual(['SUP']);
  });
  it('still offers the same key of another site', () => {
    expect(projectsToOffer(refs('WEB', 'NW'), mapped, nw, ALL).map((p) => p.key)).toEqual(['WEB', 'NW']);
  });
});

describe('pairProblem (FR-20)', () => {
  const mapped = [map('Acme', 'WEB', 'p1')];
  it('one site and key maps once, and says through whom', () => {
    expect(pairProblem(map('Support', 'WEB', 'p2'), mapped, ALL, PROJECTS)).toBe('WEB on acme.atlassian.net is already mapped, through Acme.');
    expect(pairProblem(map('Acme', 'WEB', 'p2'), mapped, [acme], PROJECTS)).toBe('WEB is already mapped — a Jira project maps to one Francois project.');
  });
  it('the same key of two sites: two Francois projects, never one', () => {
    expect(pairProblem(map('Northwind', 'WEB', 'p2'), mapped, ALL, PROJECTS)).toBeNull();
    expect(pairProblem(map('Northwind', 'WEB', 'p1'), mapped, ALL, PROJECTS)).toBe('site already has a WEB project, from acme.atlassian.net.');
  });
});

describe('accountChoices (the Account cell)', () => {
  it('offers the accounts of the same site, and all of them to a mapping without one', () => {
    expect(accountChoices(map('Acme', 'ORB', 'p1'), ALL).map((c) => c.id)).toEqual(['Acme', 'Support']);
    expect(accountChoices(map('Northwind', 'NW', 'p1'), ALL).map((c) => c.id)).toEqual(['Northwind']);
    expect(accountChoices(map(undefined, 'OLD', 'p1'), ALL)).toHaveLength(3);
  });
});

describe('the counts', () => {
  const web = map('Acme', 'WEB', 'p1');
  const web2 = map('Northwind', 'WEB', 'p2', 'labels = x');

  it('are asked per account, or for one project when the others are known', () => {
    const orb = map('Acme', 'ORB', 'p1');
    const rows = [web, orb, web2, map(undefined, 'OLD', 'p1'), map('Support', 'SUP', 'p1')];
    const live = [acme, nw, conn('Support', 'acme.atlassian.net', { state: 'signed-out' })];
    expect(countsToAsk(rows, DEFAULT, live, {})).toEqual([
      { input: { connectionId: 'Acme', countOnly: true }, rows: [web, orb] },
      { input: { connectionId: 'Northwind', jiraProjectKey: 'WEB', countOnly: true }, rows: [web2] },
    ]);
    const known: RowCounts = { [countKey(web, DEFAULT)]: { kind: 'count', total: 1, truncated: false } };
    expect(countsToAsk([web, orb], DEFAULT, live, known)).toEqual([{ input: { connectionId: 'Acme', jiraProjectKey: 'ORB', countOnly: true }, rows: [orb] }]);
    // One that could not be counted is asked again.
    expect(countsToAsk([web], DEFAULT, live, { [countKey(web, DEFAULT)]: { kind: 'none' } })).toHaveLength(1);
  });

  it('an answer lands on its own row and query, whatever the other says', () => {
    let c = withCounting({}, [web, web2], DEFAULT);
    expect(queryCell(web, DEFAULT, c)).toBe('Default · counting…');
    c = withAnswer(c, [web, web2], DEFAULT, ok(group(web, { total: 6 }), group(web2, { error: BAD })));
    expect(queryCell(web, DEFAULT, c)).toBe('Default · 6 results');
    expect(queryCell(web2, DEFAULT, c)).toBe('Custom · not counted');
    expect(c[countKey(web2, DEFAULT)]).toEqual({ kind: 'refused', message: "Field 'sprnt' does not exist." });
    // Another query of the same row has no figure yet.
    expect(queryCell(web, 'other', c)).toBe('Default · not counted');
  });

  it('a superseded answer changes nothing; a failed one is not counted', () => {
    const c = withCounting({}, [web], DEFAULT);
    expect(withAnswer(c, [web], DEFAULT, ok(group(web, { error: err('JIRA_UNREACHABLE', 'x', { superseded: true }) })))).toEqual(c);
    expect(queryCell(web, DEFAULT, withAnswer(c, [web], DEFAULT, { ok: false, error: err('INTERNAL') }))).toBe('Default · not counted');
    expect(queryCell(map(undefined, 'OLD', 'p1'), DEFAULT, {})).toBe('Not listed');
  });

  it('the default query adds up the projects that use it, and no other', () => {
    const orb = map('Acme', 'ORB', 'p1');
    let c = withAnswer({}, [web, orb, web2], DEFAULT, ok(group(web, { total: 6 }), group(orb, { total: 1 }), group(web2, { total: 30 })));
    expect(defaultCount([web, orb, web2], DEFAULT, c)).toBe('7 results');
    c = withCounting(c, [orb], DEFAULT);
    expect(defaultCount([web, orb, web2], DEFAULT, c)).toBe('counting…');
    expect(defaultCount([web2], DEFAULT, c)).toBeNull();
    expect(defaultCount([web], DEFAULT, {})).toBe('not counted');
  });
});

describe('commitRowQuery (FR-37)', () => {
  const row = map('Northwind', 'WEB', 'p2', 'labels = old');
  const saved = {} as JiraSettings;
  const run = async (draft: string, answer: Result<JiraListData>, connected = true, m = row) => {
    const ask = vi.fn(async () => answer);
    const save = vi.fn(async () => saved as JiraSettings | null);
    const r = await commitRowQuery({ mapping: m, draft, defaultJql: DEFAULT, connected, ask, save });
    return { r, ask, save };
  };

  it('a wrong query saves nothing, and is asked of its own account only', async () => {
    const { r, ask, save } = await run(' sprnt in x ', ok(group(row, { error: BAD })));
    expect(r).toEqual({ kind: 'refused', message: "Field 'sprnt' does not exist." });
    expect(save).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledWith({ jql: 'sprnt in x', connectionId: 'Northwind', jiraProjectKey: 'WEB' });
  });
  it('a query Jira accepts is saved, with its count', async () => {
    const answer = ok(group(row, { total: 4 }));
    const { r, save } = await run('labels = new', answer);
    expect(save).toHaveBeenCalledWith('labels = new');
    expect(r).toEqual({ kind: 'saved', answer });
  });
  it('an account that does not answer, or is disconnected: saved, not checked', async () => {
    const down = await run('labels = new', ok(group(row, { error: err('JIRA_UNREACHABLE') })));
    expect(down.r).toEqual({ kind: 'unchecked' });
    expect(down.save).toHaveBeenCalledWith('labels = new');
    const out = await run('labels = new', ok(), false);
    expect(out.ask).not.toHaveBeenCalled();
    expect(out.r).toEqual({ kind: 'unchecked' });
  });
  it('blank, or the default query, means the default; unchanged means nothing', async () => {
    for (const draft of ['  ', DEFAULT]) {
      const { r, ask, save } = await run(draft, ok());
      expect(save).toHaveBeenCalledWith(undefined);
      expect(ask).not.toHaveBeenCalled();
      expect(r).toEqual({ kind: 'saved' });
    }
    expect((await run('labels = old', ok())).r).toEqual({ kind: 'same' });
    expect((await run(DEFAULT, ok(), true, map('Acme', 'ORB', 'p1'))).r).toEqual({ kind: 'same' });
  });
  it('only the last draft is saved, and a check that lost its place is asked again', async () => {
    const lost = ok(group(row, { error: err('JIRA_UNREACHABLE', 'x', { superseded: true }) }));
    const save = vi.fn(async () => saved as JiraSettings | null);
    const base = { mapping: row, draft: 'labels = new', defaultJql: DEFAULT, connected: true, save };
    expect(await commitRowQuery({ ...base, ask: async () => ok(group(row)), stale: () => true })).toEqual({ kind: 'same' });
    expect(save).not.toHaveBeenCalled();
    const ask = vi.fn().mockResolvedValueOnce(lost).mockResolvedValue(ok(group(row, { error: BAD })));
    expect((await commitRowQuery({ ...base, ask })).kind).toBe('refused');
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it('a save the core refused is not reported as saved', async () => {
    const r = await commitRowQuery({ mapping: row, draft: 'a = "', defaultJql: DEFAULT, connected: false, ask: vi.fn(), save: async () => null });
    expect(r).toEqual({ kind: 'failed' });
  });
});

describe('a row whose account is changed while its query is checked (FR-37)', () => {
  const row = map('Acme', 'WEB', 'p1');
  const moved = map('Support', 'WEB', 'p1');
  const web2 = map('Northwind', 'WEB', 'p2', 'labels = web');
  const settings = (...mappings: JiraProjectMapping[]) => ({ mappings }) as JiraSettings;

  it('is found again by its project, and not mistaken for another one', () => {
    expect(withRowQuery(settings(row, web2), row, 'labels = new')!.mappings).toEqual([{ ...row, jql: 'labels = new' }, web2]);
    expect(withRowQuery(settings({ ...row, jql: 'x' }), row, undefined)!.mappings).toEqual([row]);
    expect(withRowQuery(settings(moved, web2), row, 'labels = new')).toBeNull();
    expect(movedRow(settings(moved, web2), row)).toEqual(moved);
    expect(movedRow(settings(row), row)).toBeUndefined();
    expect(movedRow(settings(web2), row)).toBeUndefined();
  });
  it('its query is not reported as saved', async () => {
    const r = await commitRowQuery({ mapping: row, draft: 'labels = new', defaultJql: DEFAULT, connected: true, ask: async () => ok(group(row)), save: async () => 'gone' });
    expect(r).toEqual({ kind: 'gone' });
  });
});

describe('a count that lost its place to a refused query (FR-37)', () => {
  const web = map('Acme', 'WEB', 'p1');
  it('is asked again, not left counting', () => {
    const lost = ok(group(web, { error: err('INTERNAL', 'x', { superseded: true }) }));
    const c = withAnswer(withCounting({}, [web], DEFAULT), [web], DEFAULT, lost);
    expect(countsToAsk([web], DEFAULT, [acme], c)).toEqual([]);
    const again = withoutCounting(c, [web], DEFAULT);
    expect(countsToAsk([web], DEFAULT, [acme], again).map((a) => a.rows)).toEqual([[web]]);
    const counted = withAnswer(c, [web], DEFAULT, ok(group(web, { total: 2 })));
    expect(withoutCounting(counted, [web], DEFAULT)).toEqual(counted);
  });
});

describe('commitDefaultQuery (FR-37)', () => {
  const a = map('Acme', 'ORB', 'p1');
  const b = map('Northwind', 'NW', 'p2');
  const run = async (answer: Result<JiraListData>, asks = true) => {
    const ask = vi.fn(async () => answer);
    const save = vi.fn(async () => ({}) as JiraSettings | null);
    return { r: await commitDefaultQuery({ jql: 'sprint in x', asks, ask, save }), ask, save };
  };

  it('refused by every account: nothing is saved', async () => {
    const { r, save } = await run(ok(group(a, { error: BAD }), group(b, { error: BAD })));
    expect(r).toEqual({ kind: 'refused', message: "Field 'sprnt' does not exist." });
    expect(save).not.toHaveBeenCalled();
  });
  it('refused by one of two: saved, and only its rows are marked', async () => {
    const answer = ok(group(a, { total: 3 }), group(b, { error: BAD }));
    const { r, save } = await run(answer);
    expect(save).toHaveBeenCalledOnce();
    expect(r).toEqual({ kind: 'saved', answer });
    const counts = withAnswer({}, [a, b], 'sprint in x', answer);
    const line = (m: JiraProjectMapping) => rowLine(m, { defaultJql: 'sprint in x', count: counts[countKey(m, 'sprint in x')], connections: ALL, commit: undefined, open: false });
    expect(line(a)).toBeNull();
    expect(line(b)).toEqual({ text: 'Northwind refuses the default query. Give this project its own.', bad: true });
  });
  it('nobody to ask: saved as it is', async () => {
    const { r, ask } = await run(ok(), false);
    expect(ask).not.toHaveBeenCalled();
    expect(r).toEqual({ kind: 'saved' });
  });
});

describe('rowLine (75g, 75j)', () => {
  const line = (m: JiraProjectMapping, over: Partial<Parameters<typeof rowLine>[1]> = {}) => rowLine(m, { defaultJql: DEFAULT, count: undefined, connections: ALL, commit: undefined, open: true, ...over });
  const custom = map('Northwind', 'NW', 'p1', 'labels = x');

  it('says which query runs, and as whom', () => {
    expect(line(map('Acme', 'ORB', 'p1'))?.text).toBe('Uses the default query. Edit it to give ORB its own.');
    expect(line(custom)?.text).toBe('Runs as me@Northwind, in NW only. currentUser() is that account.');
    expect(line(custom, { open: false })).toBeNull();
  });
  it('a refused draft says why, and that the saved one still works', () => {
    expect(line(custom, { commit: { kind: 'refused', message: "Field 'sprnt' does not exist" } })).toEqual({ text: "Field 'sprnt' does not exist. The last saved query still lists tickets.", bad: true });
  });
  it('saved without an answer names the account, unless it is the only one', () => {
    expect(line(custom, { commit: { kind: 'unchecked' } })?.text).toBe('Saved, not checked: Northwind could not be reached.');
    expect(line(custom, { commit: { kind: 'unchecked' }, connections: [nw] })?.text).toBe('Saved, not checked: Jira could not be reached.');
  });
  it('the figure follows the last draft, until a count arrives', () => {
    const six = { kind: 'count', total: 6, truncated: false } as const;
    expect(fieldFigure(six, undefined)).toBe('6 results');
    expect(fieldFigure(six, { kind: 'checking' })).toBe('counting…');
    expect(fieldFigure(six, { kind: 'refused', message: 'x' })).toBe('not saved');
    expect(fieldFigure(undefined, { kind: 'unchecked' })).toBe('not checked');
    // The account answered since.
    expect(fieldFigure(six, { kind: 'unchecked' })).toBe('6 results');
    expect(line(custom, { commit: { kind: 'unchecked' }, count: six })?.text).toContain('Runs as');
  });
  it('one account refusing the default query is not named', () => {
    expect(line(map('Northwind', 'NW', 'p1'), { open: false, connections: [nw], count: { kind: 'refused', message: 'x' } })?.text).toBe('Jira refuses the default query. Give this project its own.');
  });
  it('a mapping without an account says what to do, open or not', () => {
    expect(line(map(undefined, 'OLD', 'p1'), { open: false })).toEqual({ text: 'No account reads OLD. Choose one to list its tickets.', bad: false });
  });
  it('rows are told apart by account and key', () => {
    expect(mappingId(map('Acme', 'WEB', 'p1'))).not.toBe(mappingId(map('Northwind', 'WEB', 'p1')));
  });
});
