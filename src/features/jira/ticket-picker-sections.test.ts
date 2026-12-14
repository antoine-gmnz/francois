// jira-multi-account FR-41–FR-45 (MJ-7, FRAN-100): New task › From a ticket, one section per mapped project.
import { describe, expect, it } from 'vitest';
import type { AppError, Result } from '../../../contract/common';
import type { JiraConnection, JiraListData, JiraSettings, JiraTicketGroup, JiraTicketSummary } from '../../../contract/jira-tickets';
import { refUid } from '../../lib/ticket-uid';
import { answered, arrivedCount, asked, cursorIn, detailErrorLine, listOf, queryLine, sectionCount, sectionNotice, sectionsInScope, siteLine, type SectionStates } from './ticket-picker-sections';

const conn = (id: string, site: string, over: Partial<JiraConnection> = {}): JiraConnection => ({ id, label: id, site, email: `me@${id}`, state: 'connected', transport: 'rest', checkedAt: 1, tokenSavedAt: 1, ...over });
const acme = conn('Acme', 'acme.atlassian.net');
const nw = conn('Northwind', 'northwind.atlassian.net');
const ALL = [acme, nw];
const settings = {
  enabled: true,
  jql: 'assignee = currentUser()',
  mappings: [
    { connectionId: 'Northwind', jiraProjectKey: 'WEB', projectId: 'p2', jql: 'labels = x' },
    { connectionId: 'Acme', jiraProjectKey: 'WEB', projectId: 'p1' },
    { connectionId: 'Acme', jiraProjectKey: 'DOC', projectId: 'p1' },
    { jiraProjectKey: 'OLD', projectId: 'p1' },
  ],
} as unknown as JiraSettings;
const DEFS = sectionsInScope(settings, ALL, null);
const [webA, docA, webN] = DEFS;

const t = (c: JiraConnection, id: string, key: string, summary = 'Retry the callback'): JiraTicketSummary => ({ id, key, site: c.site, connectionId: c.id, summary, url: '', type: 'Bug', status: { name: 'To Do', category: 'todo' }, projectId: 'p1' });
const group = (c: JiraConnection, jiraProjectKey: string, tickets: JiraTicketSummary[], over: Partial<JiraTicketGroup> = {}): JiraTicketGroup => ({ connectionId: c.id, site: c.site, jiraProjectKey, tickets, total: tickets.length, truncated: false, ...over });
const err = (code: AppError['code'], detail?: object): AppError => ({ code, message: 'Northwind: x', detail });
const ok = (...groups: JiraTicketGroup[]): Result<JiraListData> => ({ ok: true, data: { groups } });

// Two accounts, each with its own WEB-12 — the same id and the same key.
const fromAcme = ok(group(acme, 'WEB', [t(acme, '1', 'WEB-12'), t(acme, '2', 'WEB-13', 'Document the policy')]), group(acme, 'DOC', []));
const fromNw = ok(group(nw, 'WEB', [t(nw, '1', 'WEB-12', 'Resize the queue')]));
const start = () => asked(asked({}, [webA, docA], 1), [webN], 2);
const both = () => answered(answered(start(), DEFS, 1, fromAcme), DEFS, 2, fromNw);

describe('sectionsInScope', () => {
  it('one per mapping, in the order Settings shows them; one without an account is never listed', () => {
    expect(DEFS.map((d) => [d.account, d.jiraProjectKey])).toEqual([
      ['Acme', 'WEB'],
      ['Acme', 'DOC'],
      ['Northwind', 'WEB'],
    ]);
  });
  it('follows the active project', () => {
    expect(sectionsInScope(settings, ALL, 'p2').map((d) => d.account)).toEqual(['Northwind']);
    expect(sectionsInScope(settings, ALL, 'other')).toEqual([]);
  });
});

describe('the answers', () => {
  it('each account fills its own sections when it arrives, in the order of Settings', () => {
    const late = answered(start(), DEFS, 2, fromNw);
    expect(listOf(DEFS, late, '').rows.map((r) => r.site)).toEqual([nw.site]);
    expect(listOf(DEFS, late, '').sections.map((s) => s.data.phase)).toEqual(['loading', 'loading', 'ok']);
    expect(listOf(DEFS, both(), '').rows.map((r) => [r.site, r.key])).toEqual([
      [acme.site, 'WEB-12'],
      [acme.site, 'WEB-13'],
      [nw.site, 'WEB-12'],
    ]);
  });
  it('an account that is down takes no one else with it', () => {
    const s = answered(answered(start(), DEFS, 1, fromAcme), DEFS, 2, { ok: false, error: err('INTERNAL') });
    expect(s[webN.id].data.phase).toBe('error');
    expect(listOf(DEFS, s, '').rows).toHaveLength(2);
  });
  it('an answer to an older request changes nothing', () => {
    const retried = asked(both(), [webN], 3);
    const late = answered(retried, DEFS, 2, ok(group(nw, 'WEB', [])));
    expect(late[webN.id].data.phase).toBe('loading');
    expect(answered(late, DEFS, 3, fromNw)[webN.id].data.phase).toBe('ok');
  });
  it('Retry asks one section, and leaves the others as they are', () => {
    const s = asked(both(), [webN], 3);
    expect([s[webA.id].data.phase, s[docA.id].data.phase, s[webN.id].data.phase]).toEqual(['ok', 'ok', 'loading']);
  });
  it('a project the core did not answer for can be tried again', () => {
    expect(answered(start(), DEFS, 1, ok(group(acme, 'WEB', [])))[docA.id].data.phase).toBe('error');
  });
});

describe('one list across the sections', () => {
  it('two tickets of one key are two rows, with two identities', () => {
    const { rows } = listOf(DEFS, both(), 'web-12');
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(refUid)).size).toBe(2);
  });
  it('a row is numbered across the sections, so the arrows run through them', () => {
    const { sections, rows } = listOf(DEFS, both(), '');
    expect(sections.map((s) => s.start)).toEqual([0, 2, 2]);
    expect(rows[sections[2].start]).toBe(sections[2].tickets[0]);
  });
  it('the cursor stays on its ticket when another account answers above it', () => {
    const one = listOf(DEFS, answered(start(), DEFS, 2, fromNw), '').rows;
    const uid = refUid(one[0]);
    expect(cursorIn(one, uid)).toBe(0);
    expect(cursorIn(listOf(DEFS, both(), '').rows, uid)).toBe(2);
    // Filtered out, or never moved: the first row.
    expect(cursorIn(listOf(DEFS, both(), 'document').rows, uid)).toBe(0);
    expect(cursorIn(one, null)).toBe(0);
    expect(cursorIn([], uid)).toBe(-1);
  });
  it('the filter hides a section without a match, never one in error or still loading', () => {
    let s: SectionStates = answered(start(), DEFS, 1, fromAcme);
    expect(listOf(DEFS, s, 'document').sections.map((x) => x.def.id)).toEqual([webA.id, webN.id]);
    s = answered(s, DEFS, 2, ok(group(nw, 'WEB', [], { error: err('JIRA_UNREACHABLE') })));
    const f = listOf(DEFS, s, 'document');
    expect(f.sections.map((x) => x.def.id)).toEqual([webA.id, webN.id]);
    expect(f.rows.map((r) => r.key)).toEqual(['WEB-13']);
    expect(listOf(DEFS, s, '').sections).toHaveLength(3);
  });
  it('says when nothing matches', () => {
    expect(listOf(DEFS, both(), 'nothing-like-it')).toMatchObject({ sections: [], rows: [], noMatch: true });
    expect(listOf(DEFS, both(), '').noMatch).toBe(false);
    expect(listOf(DEFS, start(), 'x').noMatch).toBe(false);
  });
});

describe('sectionNotice (FR-42)', () => {
  const failed = (code: AppError['code'], c: JiraConnection = nw, several = true, detail?: object) => sectionNotice(webN, { phase: 'error', error: err(code, detail) }, c, several);
  it('each trouble has its own way out', () => {
    expect(failed('JIRA_UNREACHABLE')).toEqual({ text: "Couldn't reach northwind.atlassian.net.", bad: true, action: 'retry' });
    expect(failed('JIRA_JQL_INVALID', nw, true, { message: "field 'sprnt' does not exist." })).toEqual({ text: "Jira refused this query: field 'sprnt' does not exist.", bad: true, action: 'edit' });
    expect(failed('JIRA_NOT_CONNECTED')).toEqual({ text: 'Jira refused the token saved for Northwind.', bad: true, action: 'reconnect' });
    expect(failed('JIRA_NOT_CONNECTED', conn('Northwind', nw.site, { tokenSavedAt: undefined }))).toEqual({ text: 'Northwind is disconnected.', bad: false, action: 'reconnect' });
    expect(failed('INTERNAL', nw, true, { message: 'no answer' })).toEqual({ text: "Couldn't list WEB: no answer", bad: true, action: 'retry' });
  });
  it('does not name the only account', () => {
    expect(failed('JIRA_NOT_CONNECTED', nw, false)?.text).toBe('Jira refused the saved token.');
    expect(failed('JIRA_NOT_CONNECTED', conn('Northwind', nw.site, { tokenSavedAt: undefined }), false)?.text).toBe('Jira is disconnected.');
  });
  it('an empty section says so, and one with tickets says nothing', () => {
    expect(sectionNotice(docA, { phase: 'ok', tickets: [], total: 0, truncated: false }, acme, true)).toEqual({ text: 'No tickets match this query.', bad: false, action: 'edit' });
    expect(sectionNotice(webA, both()[webA.id].data, acme, true)).toBeNull();
  });
});

describe('the figures', () => {
  it('a head counts what arrived', () => {
    expect(sectionCount({ phase: 'loading' })).toBe('…');
    expect(sectionCount({ phase: 'error', error: err('INTERNAL') })).toBe('—');
    expect(sectionCount({ phase: 'ok', tickets: [], total: 0, truncated: false })).toBe('0');
    expect(sectionCount({ phase: 'ok', tickets: [t(acme, '1', 'A-1')], total: 80, truncated: true })).toBe('1+');
  });
  it('the roster counts the sections that arrived; one in error adds nothing', () => {
    expect(arrivedCount(DEFS, start())).toBeNull();
    expect(arrivedCount(DEFS, answered(start(), DEFS, 1, fromAcme))).toBe(2);
    expect(arrivedCount(DEFS, both())).toBe(3);
    const down = answered(answered(start(), DEFS, 1, fromAcme), DEFS, 2, { ok: false, error: err('INTERNAL') });
    expect(arrivedCount(DEFS, down)).toBe(2);
    expect(arrivedCount(sectionsInScope(settings, ALL, 'p2'), both())).toBe(1);
  });
});

describe('the words around the list', () => {
  it('the query is the one of the ticket, with its project when there are several', () => {
    expect(queryLine(DEFS, t(nw, '1', 'WEB-12'))).toBe('WEB · labels = x');
    expect(queryLine(DEFS, t(acme, '1', 'WEB-12'))).toBe('WEB · assignee = currentUser()');
    expect(queryLine([webN], null)).toBe('labels = x');
    expect(queryLine([], null)).toBe('');
  });
  it('the head of the dialog counts the accounts, or gives the site of the only one', () => {
    expect(siteLine([acme])).toBe('acme.atlassian.net');
    expect(siteLine(ALL)).toBe('2 accounts');
    expect(siteLine([])).toBeNull();
    expect(siteLine(null)).toBeNull();
  });
  it('a ticket that cannot be read is said with its own account', () => {
    const line = (code: AppError['code'], several = true) => detailErrorLine(err(code), { key: 'WEB-12', site: nw.site }, nw, several);
    expect(line('JIRA_TICKET_NOT_FOUND')).toBe('WEB-12 no longer exists in Jira (or you lost access)');
    expect(line('JIRA_PROJECT_NOT_MAPPED')).toBe('WEB is not mapped to a project — Settings › Jira');
    expect(line('JIRA_NOT_CONNECTED')).toBe('Jira refused the token saved for Northwind.');
    expect(line('JIRA_UNREACHABLE')).toBe("Couldn't reach northwind.atlassian.net.");
  });
});
