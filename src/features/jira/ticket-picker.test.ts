import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { JiraConnection, JiraSettings, JiraTicketDetail, JiraTicketSummary } from '../../../contract/jira-tickets';
import {
  truncatedLine,
  BRIEF_MAX_BYTES,
  briefProblem,
  defaultSegment,
  filterTickets,
  jiraSegmentState,
  detailMetaLine,
  noMappingLine,
  listKey,
  moveCursor,
  sessionNameProblem,
  startInput,
  startWriteToast,
  readLastSegment,
  writeLastSegment,
  segmentStateFor,
  startWritePlan,
  ticketDraft,
  ticketMetaLine,
  ticketRef,
  workedLine,
  withSessionName,
} from './ticket-picker';

const t = (over: Partial<JiraTicketSummary>): JiraTicketSummary => ({
  id: '10001',
  site: 'acme.atlassian.net',
  key: 'ORB-412',
  url: 'https://acme.atlassian.net/browse/ORB-412',
  summary: 'OAuth state lost when the callback is retried',
  type: 'Bug',
  status: { name: 'To Do', category: 'todo' },
  projectId: 'p-orbit',
  connectionId: 'a',
  ...over,
});

const TICKETS = [
  t({}),
  t({ id: '10002', key: 'ORB-398', summary: 'Honour config.retry.maxAttempts in the worker', type: 'Story' }),
  t({ id: '10003', key: 'DOC-77', summary: 'Document the retry policy for integrators', type: 'Task', projectId: 'p-docs' }),
];

const account: JiraConnection = { id: 'a', label: 'acme', state: 'connected', transport: 'rest', site: 'acme.atlassian.net', email: 'me@acme.io', tokenSavedAt: 1, checkedAt: 1 };

const settings = (over: Partial<JiraSettings['writes']> = {}, enabled = true, startStatus: string | null = 'In Progress'): JiraSettings => ({
  enabled,
  mappings: [{ connectionId: 'a', jiraProjectKey: 'ORB', projectId: 'p-orbit' }],
  jql: 'assignee = currentUser()',
  branchTemplate: '{type}/{key}-{slug}',
  sessionNameTemplate: '{slug}',
  writes: {
    startTransition: true,
    handBackTransition: true,
    handBackComment: true,
    worklog: false,
    ...over,
  },
  connections: [{ connectionId: 'a', criteriaSource: { kind: 'section', heading: 'Acceptance criteria' }, startStatus, handBackStatus: 'In Review' }],
});

const detail = (over: Partial<JiraTicketDetail> = {}): JiraTicketDetail => ({
  ...t({}),
  createdAt: 0,
  description: 'When the provider is slow…',
  criteria: ['a', 'b'],
  criteriaSource: { kind: 'section', heading: 'Acceptance criteria' },
  comments: [],
  brief: 'ORB-412 · OAuth state lost…',
  transitions: {
    start: { from: 'To Do', to: 'In Progress', available: true },
    handBack: { from: 'To Do', to: 'In Review', available: true },
  },
  ...over,
});

const conn = (state: JiraConnection['state']): JiraConnection[] => [
  { id: 'a', label: 'acme', state, transport: 'rest', site: 'acme.atlassian.net', email: 'me@acme.io', checkedAt: 1 },
];

describe('filterTickets (FR-23: client-side, key + summary words)', () => {
  it('returns every row for an empty or blank query', () => {
    expect(filterTickets(TICKETS, '')).toHaveLength(3);
    expect(filterTickets(TICKETS, '   ')).toHaveLength(3);
  });
  it('matches the key case-insensitively, whole or by prefix', () => {
    expect(filterTickets(TICKETS, 'orb-398').map((x) => x.key)).toEqual(['ORB-398']);
    expect(filterTickets(TICKETS, 'doc').map((x) => x.key)).toEqual(['DOC-77']);
  });
  it('matches summary words, every token required', () => {
    // `config.retry.maxAttempts` splits into words, so ORB-398 has the word `retry`.
    expect(filterTickets(TICKETS, 'retry').map((x) => x.key)).toEqual(['ORB-398', 'DOC-77']);
    expect(filterTickets(TICKETS, 'RETR').map((x) => x.key)).toEqual(['ORB-412', 'ORB-398', 'DOC-77']);
    expect(filterTickets(TICKETS, 'retry policy').map((x) => x.key)).toEqual(['DOC-77']);
    expect(filterTickets(TICKETS, 'policy worker')).toEqual([]);
  });
  it('never matches on type or status (they are not searchable words)', () => {
    expect(filterTickets(TICKETS, 'bug')).toEqual([]);
    expect(filterTickets(TICKETS, 'todo')).toEqual([]);
  });
});

describe('ticketMetaLine (FR-23 line 3)', () => {
  it('joins sprint · points · project, dropping what is absent', () => {
    expect(ticketMetaLine(t({ sprint: 'Sprint 42', points: 3 }), 'orbit')).toBe('Sprint 42 · 3 pts · orbit');
    expect(ticketMetaLine(t({ points: 1 }), 'docs')).toBe('1 pt · docs');
    expect(ticketMetaLine(t({}), 'orbit')).toBe('orbit');
    expect(ticketMetaLine(t({}), null)).toBe('');
  });
});

describe('workedLine (FR-23: the "already worked" status line)', () => {
  const s = (over: Partial<SessionMeta>): SessionMeta =>
    ({ id: 's1', name: 'worker-max-attempts', status: 'running', startedAt: 0, lastActivityAt: 0, ...over }) as SessionMeta;
  const ref = { id: '10002', site: 'acme.atlassian.net', key: 'ORB-398', url: '', summary: '', type: 'Story' };
  it('is null when no live session works the ticket', () => {
    expect(workedLine(ref, [], 0)).toBeNull();
    expect(workedLine(ref, [s({ ticket: { ...ref, id: '99' } })], 0)).toBeNull();
    expect(workedLine(ref, [s({ ticket: ref, status: 'done' })], 0)).toBeNull();
  });
  it('matches on the site and the id (a moved ticket keeps matching) and reads the session state', () => {
    const line = workedLine(ref, [s({ ticket: { ...ref, key: 'NEW-9' }, startedAt: 0 })], 12 * 60_000);
    expect(line).toEqual({ text: 'worker-max-attempts · running 12m', kind: 'running', sessionId: 's1' });
  });
  it('a session on the same id and key of another site does not work this ticket', () => {
    const b = s({ ticket: { ...ref, site: 'client-b.atlassian.net' } });
    expect(workedLine(ref, [b], 0)).toBeNull();
    expect(workedLine(ref, [s({ ticket: { ...ref, site: undefined } })], 0)).toBeNull();
    expect(workedLine({ ...ref, site: 'client-b.atlassian.net' }, [b], 0)?.sessionId).toBe('s1');
  });
  it('prefers a session waiting on you over a running one', () => {
    const line = workedLine(ref,
      [s({ ticket: ref }), s({ id: 's2', name: 'b', ticket: ref, status: 'awaiting_approval', lastActivityAt: 0 })],
      60_000,
    );
    expect(line?.sessionId).toBe('s2');
    expect(line?.kind).toBe('approval');
  });
});

describe('jiraSegmentState (FR-22)', () => {
  it('is hidden while Jira is off or unhydrated (FR-11b)', () => {
    expect(jiraSegmentState(null, null)).toBe('hidden');
    expect(jiraSegmentState(settings({}, false), conn('connected'))).toBe('hidden');
  });
  it('is probing until a connection is known', () => {
    expect(jiraSegmentState(settings(), null)).toBe('probing');
    expect(jiraSegmentState(settings(), conn('checking'))).toBe('probing');
    expect(jiraSegmentState(settings(), null, true)).toBe('error');
  });
  it('is signed-out with no account saved', () => {
    expect(jiraSegmentState(settings(), [])).toBe('signed-out');
  });
  it('reports the connection, then the mapping', () => {
    expect(jiraSegmentState(settings(), conn('signed-out'))).toBe('signed-out');
    expect(jiraSegmentState(settings(), conn('error'))).toBe('error');
    expect(jiraSegmentState({ ...settings(), mappings: [] }, conn('connected'))).toBe('no-mapping');
    expect(jiraSegmentState(settings(), conn('connected'))).toBe('ready');
  });
});

describe('jiraSegmentState with several accounts (jira-multi-account FR-43)', () => {
  const two = { ...settings(), mappings: [{ connectionId: 'a', jiraProjectKey: 'ORB', projectId: 'p-orbit' }, { connectionId: 'b', jiraProjectKey: 'NW', projectId: 'p-infra' }] };
  const b = (state: JiraConnection['state']): JiraConnection => ({ ...conn(state)[0], id: 'b', label: 'b' });
  const of = (a: JiraConnection['state'], other: JiraConnection['state'], scope: string | null = null) => jiraSegmentState(two, [...conn(a), b(other)], false, scope);
  it('one account that answers is enough, whichever it is', () => {
    expect(of('signed-out', 'connected')).toBe('ready');
    expect(of('connected', 'error')).toBe('ready');
    expect(of('error', 'checking')).toBe('probing');
    expect(of('signed-out', 'error')).toBe('error');
    expect(of('signed-out', 'signed-out')).toBe('signed-out');
  });
  it('only the accounts of the active project count', () => {
    expect(of('signed-out', 'connected', 'p-orbit')).toBe('signed-out');
    expect(of('signed-out', 'connected', 'p-infra')).toBe('ready');
    // Nothing is mapped to it: the list itself says so.
    expect(of('signed-out', 'connected', 'p-docs')).toBe('ready');
  });
});

describe('detailMetaLine', () => {
  it('starts with the account when there are several', () => {
    expect(detailMetaLine(detail({ priority: 'High' }), 0)).toBe('Bug · High · just now');
    expect(detailMetaLine(detail(), 0, 'Acme')).toBe('Acme · Bug · just now');
  });
});

describe('defaultSegment (FR-22)', () => {
  it('reopens on the last-used segment', () => {
    expect(defaultSegment('orchestrator', 'ready')).toBe('orchestrator');
    expect(defaultSegment('blank', 'ready')).toBe('blank');
    expect(defaultSegment('ticket', 'no-mapping')).toBe('ticket');
  });
  it('never lands on a hidden ticket segment', () => {
    expect(defaultSegment('ticket', 'hidden')).toBe('blank');
  });
  it('first use: From a ticket only when connected and mapped', () => {
    expect(defaultSegment(null, 'ready')).toBe('ticket');
    expect(defaultSegment(null, 'probing')).toBe('blank');
    expect(defaultSegment(null, 'no-mapping')).toBe('blank');
    expect(defaultSegment(null, 'hidden')).toBe('blank');
  });
});

describe('segmentStateFor (a requested ticket)', () => {
  const b: JiraConnection = { ...account, id: 'b', site: 'client-b.atlassian.net', state: 'signed-out' };
  it('follows the account of the ticket, not of the active project', () => {
    const s = settings();
    s.mappings.push({ connectionId: 'b', jiraProjectKey: 'WEB', projectId: 'p-web' });
    const state = jiraSegmentState(s, [account, b], false, 'p-web');
    expect(state).toBe('signed-out');
    expect(segmentStateFor(state, s, [account, b], { site: account.site, key: 'ORB-4' })).toBe('ready');
    expect(segmentStateFor(state, s, [account, b], { site: b.site, key: 'WEB-4' })).toBe('signed-out');
    expect(segmentStateFor(state, s, [account, b], undefined)).toBe('signed-out');
  });
});

describe('startWritePlan (FR-24 / FR-31: the one start write)', () => {
  it('is not shown when Settings turned it off or picked no status', () => {
    expect(startWritePlan(settings({ startTransition: false }), [account], detail()).shown).toBe(false);
    expect(startWritePlan(settings({}, true, null), [account], detail()).shown).toBe(false);
  });
  it('defaults on, from → to', () => {
    expect(startWritePlan(settings(), [account], detail())).toEqual({ shown: true, disabled: false, defaultOn: true, from: 'To Do', to: 'In Progress', note: null });
  });
  it('with no reason (available false, no reason) stays enabled — the core passes the saved name', () => {
    const p = startWritePlan(settings(), [account], detail({ transitions: { ...detail().transitions, start: { from: 'To Do', to: 'In Progress', available: false } } }));
    expect(p.disabled).toBe(false);
    expect(p.defaultOn).toBe(true);
  });
  it('is disabled with the reason when the workflow lacks the status', () => {
    const p = startWritePlan(
      settings(),
      [account],
      detail({ key: 'FRAN-1', transitions: { ...detail().transitions, start: { from: 'To Do', to: 'In Progress', available: false, reason: 'notInWorkflow' } } }),
    );
    expect(p.disabled).toBe(true);
    expect(p.defaultOn).toBe(false);
    expect(p.note).toBe('FRAN has no "In Progress" — skipped');
  });
  it('a ticket moved to a project of the other account has the status of that one (jira-multi-account FR-47)', () => {
    const b: JiraConnection = { ...account, id: 'b' };
    const s = settings({}, true, null);
    s.mappings.push({ connectionId: 'b', jiraProjectKey: 'WEB', projectId: 'p-web' });
    s.connections.push({ connectionId: 'b', criteriaSource: { kind: 'section', heading: 'x' }, startStatus: 'In Progress', handBackStatus: null });
    expect(startWritePlan(s, [account, b], detail({ key: 'WEB-9' })).shown).toBe(true);
    expect(startWritePlan(s, [account, b], detail()).shown).toBe(false);
  });
  it('defaults off when the ticket is already there (FR-21)', () => {
    const p = startWritePlan(settings(), [account], detail({ transitions: { ...detail().transitions, start: { from: 'In Progress', to: 'In Progress', available: false, reason: 'already' } } }));
    expect(p.disabled).toBe(false);
    expect(p.defaultOn).toBe(false);
    expect(p.note).toBe('Already In Progress');
  });
});

describe('ticketDraft + withSessionName (FR-10 / FR-24 short name)', () => {
  it('renders the session name and the branch from the templates', () => {
    const d = ticketDraft(detail(), settings());
    expect(d.sessionName).toBe('oauth-state-lost-when-the-callback-is');
    expect(d.branch).toBe('fix/ORB-412-oauth-state-lost-when-the-callback-is');
    expect(d.brief).toBe('ORB-412 · OAuth state lost…');
    expect(d.branchTouched).toBe(false);
  });
  it("editing the name re-renders the branch's slug", () => {
    const d = withSessionName(ticketDraft(detail(), settings()), detail(), settings(), 'oauth-state-retry');
    expect(d.branch).toBe('fix/ORB-412-oauth-state-retry');
  });
  it('FR-21: a worked ticket defaults to the first session branch + -2, -3…', () => {
    const ref = { id: '10001', site: 'acme.atlassian.net', key: 'ORB-412', url: '', summary: '', type: 'Bug' };
    const sess = (id: string, startedAt: number, branch: string, ticket = ref) =>
      ({ id, startedAt, ticket, worktree: { branch, baseRef: 'main' } }) as unknown as SessionMeta;
    const first = sess('a', 1, 'fix/ORB-412-oauth');
    const d = ticketDraft(detail(), settings(), [sess('b', 2, 'fix/ORB-412-oauth-2'), first, sess('c', 0, 'other', { ...ref, id: '9' })]);
    expect(d.branch).toBe('fix/ORB-412-oauth-3');
    expect(d.branchTouched).toBe(true);
    expect(withSessionName(d, detail(), settings(), 'renamed').branch).toBe('fix/ORB-412-oauth-3');
    // The same id and key on another site: this ticket is not worked yet.
    const homonym = sess('h', 1, 'fix/ORB-412-oauth', { ...ref, site: 'client-b.atlassian.net' });
    expect(ticketDraft(detail(), settings(), [homonym]).branchTouched).toBe(false);
  });
  it('a hand-edited branch is kept', () => {
    const d0 = { ...ticketDraft(detail(), settings()), branch: 'fix/mine', branchTouched: true };
    expect(withSessionName(d0, detail(), settings(), 'other').branch).toBe('fix/mine');
  });
});

describe('validation', () => {
  it('measures the brief in UTF-8 bytes (64 KiB)', () => {
    expect(briefProblem('')).toBe('The brief cannot be empty.');
    expect(briefProblem('a'.repeat(BRIEF_MAX_BYTES))).toBeNull();
    // 'é' is two bytes: 32769 of them is 65538 bytes — over, though .length is under.
    expect(briefProblem('é'.repeat(32_769))).toBe('Brief is too long (65 KiB / 64)');
  });
  it('the short name is 1–60 characters', () => {
    expect(sessionNameProblem('  ')).not.toBeNull();
    expect(sessionNameProblem('x'.repeat(61))).not.toBeNull();
    expect(sessionNameProblem('oauth-state-retry')).toBeNull();
  });
});

describe('ticketRef + startInput (the ticket → JiraStartInput mapping)', () => {
  it('keeps the ref tiny', () => {
    expect(ticketRef(detail())).toEqual({
      id: '10001',
      key: 'ORB-412',
      url: 'https://acme.atlassian.net/browse/ORB-412',
      summary: 'OAuth state lost when the callback is retried',
      type: 'Bug',
      site: 'acme.atlassian.net',
    });
  });
  const draft = { brief: 'edited brief', branch: ' fix/ORB-412-x ', sessionName: ' x ', branchTouched: false };
  it('sends the edited brief, trimmed branch and name, and the ticked write', () => {
    const plan = startWritePlan(settings(), [account], detail());
    expect(startInput(detail(), draft, { modelId: 'opus', modelTouched: true }, plan, true)).toEqual({
      ticket: ticketRef(detail()),
      brief: 'edited brief',
      branch: 'fix/ORB-412-x',
      sessionName: 'x',
      modelId: 'opus',
      startTransition: true,
    });
  });
  it('omits the model when it is the project default', () => {
    const plan = startWritePlan(settings(), [account], detail());
    expect(startInput(detail(), draft, { modelId: 'opus', modelTouched: false }, plan, true).modelId).toBeUndefined();
  });
  it('an unticked write is not sent', () => {
    const plan = startWritePlan(settings(), [account], detail());
    expect(startInput(detail(), draft, { modelId: '', modelTouched: false }, plan, false).startTransition).toBe(false);
  });
  it('a hidden or disabled write is never sent, whatever the switch says', () => {
    const hidden = startWritePlan(settings({ startTransition: false }), [account], detail());
    expect(startInput(detail(), draft, { modelId: '', modelTouched: false }, hidden, true).startTransition).toBe(false);
    const disabled = startWritePlan(
      settings(),
      [account],
      detail({ transitions: { ...detail().transitions, start: { from: 'a', to: 'b', available: false, reason: 'notInWorkflow' } } }),
    );
    expect(startInput(detail(), draft, { modelId: '', modelTouched: false }, disabled, true).startTransition).toBe(false);
  });
});

describe('list keyboard (FR-23 / §3 keys)', () => {
  it('moves the cursor within bounds', () => {
    expect(moveCursor(-1, 1, 3)).toBe(0);
    expect(moveCursor(0, -1, 3)).toBe(0);
    expect(moveCursor(2, 1, 3)).toBe(2);
    expect(moveCursor(1, 1, 3)).toBe(2);
    expect(moveCursor(0, 1, 0)).toBe(-1);
  });
  it('acts from the filter or the list only', () => {
    expect(listKey({ key: 'ArrowDown', scope: 'list' })).toBe('down');
    expect(listKey({ key: 'ArrowUp', scope: 'filter' })).toBe('up');
    expect(listKey({ key: 'Enter', scope: 'filter' })).toBe('select');
    expect(listKey({ key: 'Enter', scope: 'list' })).toBe('select');
    // the brief, a switch, the model menu keep their own keys
    expect(listKey({ key: 'ArrowDown', scope: 'other' })).toBeNull();
    expect(listKey({ key: 'Enter', scope: 'other' })).toBeNull();
    expect(listKey({ key: 'ArrowDown', scope: 'field' })).toBeNull();
    expect(listKey({ key: 'Enter', scope: 'field' })).toBeNull();
  });
  it('/ focuses the filter, except from a text field', () => {
    expect(listKey({ key: '/', scope: 'list' })).toBe('filter');
    expect(listKey({ key: '/', scope: 'other' })).toBe('filter');
    expect(listKey({ key: '/', scope: 'field' })).toBeNull();
    expect(listKey({ key: '/', scope: 'filter' })).toBeNull();
  });
});

describe('noMappingLine (§7)', () => {
  it('names the active project, when there is one', () => {
    expect(noMappingLine(null)).toBe('No Jira project is mapped to a Francois project yet');
    expect(noMappingLine('orbit')).toBe('No Jira project is mapped to orbit');
  });
});

describe('startWriteToast', () => {
  it('speaks only for a failed start write', () => {
    expect(startWriteToast('ORB-412', [])).toBeNull();
    expect(startWriteToast('ORB-412', [{ kind: 'startTransition', outcome: 'done', at: 1 }])).toBeNull();
    expect(startWriteToast('ORB-412', [{ kind: 'startTransition', outcome: 'skipped', reason: 'already', at: 1 }])).toBeNull();
    expect(
      startWriteToast('ORB-412', [
        { kind: 'startTransition', outcome: 'failed', error: { code: 'JIRA_UNREACHABLE', message: 'offline' }, at: 1 },
      ]),
    ).toBe('Session started, but ORB-412 was not moved in Jira — offline');
  });
});

describe('last-used segment', () => {
  it('round-trips through storage and ignores junk', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readLastSegment(st)).toBeNull();
    writeLastSegment('orchestrator', st);
    expect(readLastSegment(st)).toBe('orchestrator');
    m.set('francois.newTask.segment', 'nope');
    expect(readLastSegment(st)).toBeNull();
  });
});

describe('truncatedLine (§7 more than 50, FRAN-29 L8)', () => {
  it('says "of N" only when Jira reported a total beyond the rows shown', () => {
    expect(truncatedLine(50, 132)).toBe('Showing 50 of 132 — narrow the query in Settings');
    expect(truncatedLine(50, 50)).toBe('Showing the first 50 — narrow the query in Settings');
  });
});
