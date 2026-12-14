// jira-tickets §6 / FR-6 / FR-11b (JI-3): the Jira store and the channel binding of its reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JiraConnection, JiraSettings } from '../../contract/jira-tickets';

const calls: Array<{ cmd: string; args: unknown }> = [];
const listens: string[] = [];
let replies: Record<string, unknown> = {};

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve(replies[cmd] ?? { ok: true, data: null });
  },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (channel: string) => {
    listens.push(channel);
    return Promise.resolve(() => {});
  },
}));

const settings: JiraSettings = {
  enabled: true,
  mappings: [
    { connectionId: 'a', jiraProjectKey: 'ORB', projectId: 'p1' },
    { connectionId: 'a', jiraProjectKey: 'A_1', projectId: 'p1', baseBranch: 'develop' },
  ],
  jql: 'project = ORB',
  branchTemplate: '{type}/{key}-{slug}',
  sessionNameTemplate: '{slug}',
  writes: {
    startTransition: true,
    handBackTransition: true,
    handBackComment: true,
    worklog: false,
  },
  connections: [{ connectionId: 'a', criteriaSource: { kind: 'section', heading: 'Acceptance criteria' }, startStatus: 'En cours', handBackStatus: null }],
};
/** The same, after everything of `a` went to `b`. */
const moved: JiraSettings = {
  ...settings,
  mappings: settings.mappings.map((m) => ({ ...m, connectionId: 'b' })),
  connections: [{ ...settings.connections[0], connectionId: 'b' }],
};
/** The uid of `10042` on the connected site. */
const SITE = 'acme.atlassian.net';
const OTHER_SITE = 'client-b.atlassian.net';
const UID = `${SITE}/10042`;
const connected: JiraConnection = { id: 'a', label: 'acme', state: 'connected', transport: 'rest', site: 'acme.atlassian.net', email: 'me@acme.io', checkedAt: 1 };
const other: JiraConnection = { ...connected, id: 'b', label: 'client-b', site: 'client-b.atlassian.net' };

beforeEach(() => {
  calls.length = 0;
  listens.length = 0;
  replies = {};
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

describe('jira channel binding', () => {
  it('maps each logical channel onto its snake_case command', async () => {
    const api = await import('./api');
    await api.jiraStatus();
    await api.jiraTest('a');
    await api.jiraSettings();
    await api.jiraSaveSettings(settings);
    await api.jiraProjects('a');
    await api.jiraProjectStatuses('b');
    await api.jiraList({ jql: 'project = X', countOnly: true });
    await api.jiraList({ projectId: 'p1' });
    expect(calls.map((c) => c.cmd)).toEqual([
      'jira_status',
      'jira_test',
      'jira_settings',
      'jira_save_settings',
      'jira_projects',
      'jira_project_statuses',
      'jira_list',
      'jira_list',
    ]);
    expect(calls[4].args).toEqual({ connectionId: 'a' });
    expect(calls[5].args).toEqual({ connectionId: 'b' });
    expect(calls[7].args).toEqual({ projectId: 'p1' });
    expect(calls[3].args).toEqual({ settings });
    expect(calls[6].args).toEqual({ jql: 'project = X', countOnly: true });
    await api.onJiraEvent(() => {});
    expect(listens).toEqual(['francois://jira/event']);
  });

  it('binds jira_start flat and jira_ticket_sessions by identity (JI-4)', async () => {
    const api = await import('./api');
    calls.length = 0;
    const input = {
      ticket: { id: '10042', key: 'ORB-412', url: 'https://acme.atlassian.net/browse/ORB-412', summary: 'OAuth', type: 'Bug', site: SITE },
      brief: 'Jira ORB-412', branch: 'fix/ORB-412-oauth', sessionName: 'oauth', startTransition: true,
    };
    await api.jiraStart(input);
    await api.jiraTicketSessions({ site: SITE, ticketId: '10042' });
    expect(calls.map((c) => c.cmd)).toEqual(['jira_start', 'jira_ticket_sessions']);
    expect(calls[0].args).toEqual(input);
    expect(calls[1].args).toEqual({ site: SITE, ticketId: '10042' });
    await api.jiraGet({ site: SITE, key: 'ORB-412' });
    expect(calls[2]).toEqual({ cmd: 'jira_get', args: { site: SITE, key: 'ORB-412' } });
  });
});

describe('jira channel binding — Ticket tab (JI-7)', () => {
  it('binds jira_work, jira_set_criterion and jira_request_report flat', async () => {
    const api = await import('./api');
    calls.length = 0;
    await api.jiraWork({ site: SITE, ticketId: '10042' });
    await api.jiraSetCriterion({ site: SITE, ticketId: '10042', index: 1, checked: true });
    await api.jiraRequestReport({ sessionId: 's1', handBack: false });
    expect(calls).toEqual([
      { cmd: 'jira_work', args: { site: SITE, ticketId: '10042' } },
      { cmd: 'jira_set_criterion', args: { site: SITE, ticketId: '10042', index: 1, checked: true } },
      { cmd: 'jira_request_report', args: { sessionId: 's1', handBack: false } },
    ]);
  });
});

describe('jira channel binding — With cohorte (jira-cohorte-bridge JI-12)', () => {
  it('reads with no payload and saves under { settings }', async () => {
    const api = await import('./api');
    calls.length = 0;
    const bridge = { enabled: true, tables: [{ connectionId: 'a', stages: [], tableSaved: true }], todoCountsAsValidated: true, offerCohorteFirst: true, cp4FromJira: true };
    await api.jiraCohorteSettings();
    await api.jiraSaveCohorteSettings(bridge);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_cohorte_settings', 'jira_save_cohorte_settings']);
    expect(calls[1].args).toEqual({ settings: bridge });
  });
});

describe('ticketsToHydrate (§6)', () => {
  it('asks once per distinct ticket not already in the store', async () => {
    const { ticketsToHydrate } = await import('./jiraStore');
    const asked = new Set<string>();
    const on = (id: string, site?: string) => ({ ticket: { id, site } });
    const sessions = [on('1', SITE), on('1', SITE), on('1', OTHER_SITE), on('1'), {}, on('3', SITE)];
    expect(ticketsToHydrate(sessions, { [`${SITE}/3`]: {} }, asked)).toEqual([
      { site: SITE, ticketId: '1' },
      { site: OTHER_SITE, ticketId: '1' },
      { site: undefined, ticketId: '1' },
    ]);
    expect(ticketsToHydrate(sessions, {}, asked)).toEqual([{ site: SITE, ticketId: '3' }]);
    expect(ticketsToHydrate(sessions, {}, asked)).toEqual([]);
  });
});

describe('useJiraStore — work and reports (JI-7)', () => {
  const work = { site: SITE, ticketId: '10042', key: 'ORB-412', sessionIds: ['s1'], criteria: [{ text: 'a', checked: false }], activeMs: 0, pr: null, lastWrites: [] };

  it('a work.update replaces that ticket record; setWork does too', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ work: {}, reports: {} });
    useJiraStore.getState().applyEvent({ type: 'work.update', work });
    expect(useJiraStore.getState().work[UID]).toEqual(work);
    const ticked = { ...work, criteria: [{ text: 'a', checked: true }] };
    useJiraStore.getState().setWork(ticked);
    expect(useJiraStore.getState().work[UID].criteria[0].checked).toBe(true);
  });

  it('homonyms_of_two_sites_stay_apart: work, mirror and cp4', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ work: {}, mirror: {}, cp4: {} });
    const st = () => useJiraStore.getState();
    for (const site of [SITE, OTHER_SITE]) {
      st().applyEvent({ type: 'work.update', work: { ...work, site, sessionIds: [site] } });
      st().applyEvent({ type: 'mirror', site, ticketId: '10042', group: site === SITE ? 'review' : 'working', writes: [] });
      const move = { movedTo: site, by: { accountId: 'b', displayName: 'Sam K.' }, at: 1 };
      st().applyEvent({ type: 'cp4.proposal', site, ticketId: '10042', proposal: null, otherMove: move });
    }
    for (const map of [st().work, st().mirror, st().cp4]) expect(Object.keys(map)).toEqual([UID, `${OTHER_SITE}/10042`]);
    expect(st().work[UID].sessionIds).toEqual([SITE]);
    expect(st().mirror[UID].group).toBe('review');
    expect(st().cp4[`${OTHER_SITE}/10042`].otherMove?.movedTo).toBe(OTHER_SITE);
    // Withdrawing one leaves the other.
    st().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal: null });
    expect(Object.keys(st().cp4)).toEqual([`${OTHER_SITE}/10042`]);
  });

  it('report / report.failed record the last report state per session', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ work: {}, reports: {} });
    useJiraStore.getState().markReportPending('s1');
    expect(useJiraStore.getState().reports.s1).toEqual({ state: 'pending' });
    useJiraStore.getState().applyEvent({ type: 'report.failed', sessionId: 's1', ticketId: '10042', reason: 'noBlock' });
    expect(useJiraStore.getState().reports.s1).toEqual({ state: 'failed', reason: 'noBlock' });
    useJiraStore.getState().applyEvent({ type: 'report', sessionId: 's1', ticketId: '10042', proposals: [{ index: 0, met: true, evidence: 'e' }] });
    expect(useJiraStore.getState().reports.s1).toEqual({ state: 'done', count: 1 });
  });
});

describe('useJiraStore — the mirror (jira-cohorte-bridge JI-10)', () => {
  it('a mirror event keeps the last group and writes per ticket', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ mirror: {} });
    const done = { kind: 'mirrorTransition' as const, outcome: 'done' as const, at: 1 };
    const dup = { kind: 'mirrorComment' as const, outcome: 'skipped' as const, reason: 'already' as const, at: 1 };
    useJiraStore.getState().applyEvent({ type: 'mirror', site: SITE, ticketId: '10042', group: 'review', writes: [done, dup] });
    expect(useJiraStore.getState().mirror[UID]).toEqual({ group: 'review', writes: [done, dup] });
    const back = { kind: 'mirrorTransition' as const, outcome: 'skipped' as const, reason: 'backward' as const, at: 2 };
    useJiraStore.getState().applyEvent({ type: 'mirror', site: SITE, ticketId: '10042', group: 'working', writes: [back] });
    expect(useJiraStore.getState().mirror[UID]).toEqual({ group: 'working', writes: [back] });
  });
});

describe('useJiraStore', () => {
  it('hydrates settings and connection, counts mappings, and reads enabled', async () => {
    const { useJiraStore, hydrateJira, mappingCount, jiraEnabled } = await import('./jiraStore');
    useJiraStore.setState({ connections: null, settings: null });
    expect(mappingCount(useJiraStore.getState())).toBe(0);
    expect(jiraEnabled(useJiraStore.getState())).toBe(false);

    replies = { jira_settings: { ok: true, data: settings }, jira_status: { ok: true, data: [connected] } };
    await hydrateJira();
    expect(mappingCount(useJiraStore.getState())).toBe(2);
    expect(jiraEnabled(useJiraStore.getState())).toBe(true);
    expect(useJiraStore.getState().connections).toEqual([connected]);
  });

  it('hydrates the cohorte bridge settings with Jira on (jira-cohorte-bridge FR-22)', async () => {
    const { useJiraStore, hydrateJira } = await import('./jiraStore');
    useJiraStore.setState({ connections: null, settings: null, cohorte: null });
    const bridge = { enabled: true, stages: [], todoCountsAsValidated: true, offerCohorteFirst: false, cp4FromJira: true };
    replies = { jira_settings: { ok: true, data: settings }, jira_status: { ok: true, data: [connected] }, jira_cohorte_settings: { ok: true, data: bridge } };
    await hydrateJira();
    await new Promise((r) => setTimeout(r, 0));
    expect(useJiraStore.getState().cohorte).toEqual(bridge);
  });

  it('Disconnect (enabled = false) turns every Jira surface off and hydrating never probes', async () => {
    const { useJiraStore, jiraEnabled, hydrateJira } = await import('./jiraStore');
    useJiraStore.setState({ connections: null, settings: null });
    replies = { jira_settings: { ok: true, data: { ...settings, enabled: false } }, jira_status: { ok: true, data: [connected] } };
    expect(await hydrateJira()).toBe(false);
    expect(jiraEnabled(useJiraStore.getState())).toBe(false);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_settings']);
    expect(useJiraStore.getState().connections).toBeNull();
  });

  it('a failed read leaves the store as it was and says why; a connection event replaces the probe', async () => {
    const { useJiraStore, hydrateJira } = await import('./jiraStore');
    useJiraStore.setState({ connections: [connected, other], settings, readError: null });
    const failed = { ok: false, error: { code: 'INTERNAL', message: 'x' } };
    replies = { jira_settings: failed, jira_status: failed };
    await hydrateJira();
    expect(useJiraStore.getState().settings).toEqual(settings);
    expect(useJiraStore.getState().connections).toEqual([connected, other]);
    expect(useJiraStore.getState().readError?.code).toBe('INTERNAL');
    const out: JiraConnection = { ...connected, state: 'signed-out', checkedAt: 2 };
    useJiraStore.getState().applyEvent({ type: 'connection', connection: out });
    expect(useJiraStore.getState().connections).toEqual([out, other]);
  });

  it('a late status never replaces an event, nor brings back a removed connection', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ connections: null, removedConnections: [], readError: null });
    const st = () => useJiraStore.getState();
    st().applyEvent({ type: 'connection', connection: { ...connected, checkedAt: 5 } });
    st().applyEvent({ type: 'connection', connection: { ...other, checkedAt: 5 } });
    st().applyEvent({ type: 'connection.removed', connectionId: 'b' });
    expect(st().connections?.map((c) => c.id)).toEqual(['a']);
    st().setConnections([{ ...connected, state: 'checking', checkedAt: 0 }, { ...other, state: 'checking', checkedAt: 0 }]);
    expect(st().connections).toEqual([{ ...connected, checkedAt: 5 }]);
    st().applyEvent({ type: 'connection', connection: { ...other, checkedAt: 9 } });
    expect(st().connections?.map((c) => c.id)).toEqual(['a']);
  });
});

describe('a removed connection (jira-multi-account FR-22)', () => {
  it('takes its mappings and options out of the store, and no other', async () => {
    const { useJiraStore } = await import('./jiraStore');
    const unattached = { jiraProjectKey: 'OLD', projectId: 'p2' };
    useJiraStore.setState({ connections: [connected, other], removedConnections: [], settings: { ...settings, mappings: [...settings.mappings, ...moved.mappings, unattached], connections: [...settings.connections, ...moved.connections] } });
    useJiraStore.getState().applyEvent({ type: 'connection.removed', connectionId: 'a' });
    expect(useJiraStore.getState().settings).toEqual({ ...moved, mappings: [...moved.mappings, unattached] });
  });
});

describe('the accounts of Settings › Jira (jira-multi-account FR-36)', () => {
  const setup = async (connections: JiraConnection[]) => {
    const store = await import('./jiraStore');
    store.useJiraStore.setState({ connections, removedConnections: [], settings, jiraProjects: {} });
    calls.length = 0;
    return { ...store, st: () => store.useJiraStore.getState() };
  };
  const refused = { ok: false, error: { code: 'JIRA_NOT_CONNECTED', message: 'refused' } };

  it('adding an account leaves the first as it was, and the token nowhere', async () => {
    const { connectAccount, st } = await setup([connected]);
    replies = { jira_connect: { ok: true, data: other } };
    expect((await connectAccount({ site: 'client-b', email: 'me@acme.io', token: 'secret' })).ok).toBe(true);
    expect(st().connections).toEqual([connected, other]);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_connect']);
    expect(JSON.stringify(st())).not.toContain('secret');
  });

  it('the first one gets the mappings saved before it', async () => {
    const { connectAccount, st } = await setup([]);
    replies = { jira_connect: { ok: true, data: other }, jira_settings: { ok: true, data: moved } };
    await connectAccount({ site: 'client-b', email: 'me@acme.io', token: 't' });
    expect(st().settings).toEqual(moved);
  });

  it('replacing a token updates that account by its id, in its place', async () => {
    const { connectAccount, st } = await setup([{ ...connected, state: 'signed-out' }, other]);
    const again: JiraConnection = { ...connected, checkedAt: connected.checkedAt + 1 };
    replies = { jira_connect: { ok: true, data: again } };
    await connectAccount({ connectionId: connected.id, site: connected.site, email: connected.email, token: 't' });
    expect(st().connections).toEqual([again, other]);
  });

  it('a refused token changes nothing', async () => {
    const { connectAccount, st } = await setup([connected, other]);
    replies = { jira_connect: refused };
    expect(await connectAccount({ site: 'x', email: 'y', token: 'z' })).toEqual(refused);
    expect(st().connections).toEqual([connected, other]);
  });

  it('removing one takes its mappings and options, and keeps the other', async () => {
    const { removeAccount, st } = await setup([connected, other]);
    st().setSettings({ ...settings, mappings: [...settings.mappings, ...moved.mappings], connections: [...settings.connections, ...moved.connections] });
    replies = { jira_remove_connection: { ok: true, data: null } };
    expect((await removeAccount(connected.id)).ok).toBe(true);
    expect(st().connections).toEqual([other]);
    expect(st().settings).toEqual(moved);
  });

  it('a remove that stopped half-way keeps the account and shows what is left', async () => {
    const { removeAccount, st } = await setup([connected, other]);
    const left = { ...settings, mappings: [] };
    replies = { jira_remove_connection: refused, jira_settings: { ok: true, data: left } };
    expect((await removeAccount(connected.id)).ok).toBe(false);
    expect(st().connections).toEqual([connected, other]);
    expect(st().settings).toEqual(left);
  });

  it('keeps the projects of each account apart', async () => {
    const { loadJiraProjects, st } = await setup([connected, other]);
    replies = { jira_projects: { ok: true, data: [{ key: 'ORB', name: 'Orbit' }] } };
    await loadJiraProjects('a');
    replies = { jira_projects: refused };
    await loadJiraProjects('a');
    await loadJiraProjects('b');
    expect(st().jiraProjects).toEqual({ a: [{ key: 'ORB', name: 'Orbit' }] });
  });
});

describe('connectReplacingFirst (jira-multi-account FR-11)', () => {
  const input = { site: 'client-b', email: 'me@acme.io', token: 't' };
  const bridgeOf = (connectionId: string) => ({
    enabled: true,
    tables: [{ connectionId, stages: [], tableSaved: true }],
    todoCountsAsValidated: true,
    offerCohorteFirst: true,
    cp4FromJira: true,
  });
  const setup = async () => {
    const store = await import('./jiraStore');
    store.useJiraStore.setState({ connections: [connected], removedConnections: [], settings });
    calls.length = 0;
    return store;
  };

  it('connecting_another_site_replaces_the_first', async () => {
    const { connectReplacingFirst, useJiraStore } = await setup();
    replies = {
      jira_status: { ok: true, data: [connected] },
      jira_connect: { ok: true, data: other },
      jira_settings: { ok: true, data: settings },
      jira_save_settings: { ok: true, data: moved },
      jira_cohorte_settings: { ok: true, data: bridgeOf('a') },
      jira_save_cohorte_settings: { ok: true, data: bridgeOf('b') },
    };
    expect((await connectReplacingFirst(input)).ok).toBe(true);
    expect(useJiraStore.getState().settings).toEqual(moved);
    expect(calls).toEqual([
      { cmd: 'jira_status', args: undefined },
      { cmd: 'jira_connect', args: { input } },
      { cmd: 'jira_settings', args: undefined },
      { cmd: 'jira_save_settings', args: { settings: moved } },
      { cmd: 'jira_cohorte_settings', args: undefined },
      { cmd: 'jira_save_cohorte_settings', args: { settings: bridgeOf('b') } },
      { cmd: 'jira_remove_connection', args: { connectionId: 'a' } },
    ]);
    expect(useJiraStore.getState().connections).toEqual([other]);
    expect(useJiraStore.getState().cohorte).toEqual(bridgeOf('b'));
  });

  it('the first account ever gets the mappings saved before it, as the core attached them', async () => {
    const { connectReplacingFirst, useJiraStore } = await setup();
    useJiraStore.setState({ connections: [], settings: { ...settings, mappings: [] } });
    replies = { jira_status: { ok: true, data: [] }, jira_connect: { ok: true, data: connected }, jira_settings: { ok: true, data: settings } };
    expect((await connectReplacingFirst(input)).ok).toBe(true);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_status', 'jira_connect', 'jira_settings']);
    expect(useJiraStore.getState().settings).toEqual(settings);
  });

  it('mappings that could not be handed over keep the first account', async () => {
    const { connectReplacingFirst, useJiraStore } = await setup();
    const no = { ok: false, error: { code: 'INTERNAL', message: 'disk' } };
    replies = {
      jira_status: { ok: true, data: [connected] },
      jira_connect: { ok: true, data: other },
      jira_settings: { ok: true, data: settings },
      jira_save_settings: no,
    };
    expect(await connectReplacingFirst(input)).toEqual(no);
    expect(calls.some((c) => c.cmd === 'jira_remove_connection')).toBe(false);
    expect(useJiraStore.getState().settings).toEqual(settings);
  });

  it('replacing the token of the same account removes nothing', async () => {
    const { connectReplacingFirst, useJiraStore } = await setup();
    const again = { ...connected, checkedAt: 7 };
    replies = { jira_status: { ok: true, data: [connected] }, jira_connect: { ok: true, data: again } };
    expect((await connectReplacingFirst(input)).ok).toBe(true);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_status', 'jira_connect']);
    expect(useJiraStore.getState().connections).toEqual([again]);
  });

  it('a refused connect keeps the first, and a failed remove says so', async () => {
    const { connectReplacingFirst, useJiraStore } = await setup();
    const no = { ok: false, error: { code: 'JIRA_NOT_CONNECTED', message: 'refused' } };
    replies = { jira_status: { ok: true, data: [connected] }, jira_connect: no };
    expect(await connectReplacingFirst(input)).toEqual(no);
    expect(useJiraStore.getState().connections).toEqual([connected]);
    replies = { jira_status: { ok: true, data: [connected] }, jira_connect: { ok: true, data: other }, jira_settings: { ok: true, data: settings }, jira_save_settings: { ok: true, data: moved }, jira_cohorte_settings: { ok: true, data: { ...bridgeOf('a'), tables: [] } }, jira_remove_connection: no };
    expect(await connectReplacingFirst(input)).toEqual(no);
    expect(useJiraStore.getState().connections).toEqual([connected, other]);
  });
});

describe('hand-back drafts (FR-37, JI-8)', () => {
  it('keeps the last draft or failure per session, and clears it', async () => {
    const { useJiraStore } = await import('./jiraStore');
    const st = () => useJiraStore.getState();
    // Earlier tests' report events share this store; start from no drafts.
    useJiraStore.setState({ handBackDrafts: {} });
    st().applyEvent({ type: 'report', sessionId: 's1', ticketId: '1', proposals: [] });
    expect(st().handBackDrafts.s1).toBeUndefined();
    st().applyEvent({ type: 'report', sessionId: 's1', ticketId: '1', proposals: [], handBackDraft: 'Fixed.' });
    expect(st().handBackDrafts.s1).toMatchObject({ text: 'Fixed.' });
    st().applyEvent({ type: 'report.failed', sessionId: 's2', ticketId: '1', reason: 'busy' });
    expect(st().handBackDrafts.s2).toMatchObject({ failed: 'busy' });
    st().clearHandBackDraft('s1');
    expect(st().handBackDrafts.s1).toBeUndefined();
    expect(st().handBackDrafts.s2).toBeDefined();
  });

  it('binds the hand-back verb to jira_hand_back and sends only what it is given', async () => {
    const { jiraHandBack } = await import('./api');
    calls.length = 0;
    await jiraHandBack({ ticketId: '1', sessionId: 's1', comment: { body: 'x' } });
    expect(calls).toEqual([{ cmd: 'jira_hand_back', args: { ticketId: '1', sessionId: 's1', comment: { body: 'x' } } }]);
  });
});

describe('the CP4 watch (jira-cohorte-bridge FR-20, JI-11)', () => {
  const proposal = {
    site: SITE, ticketId: '10042', key: 'ORB-412', cohorteId: 'orb-412-oauth', root: '/r', verdict: 'ok' as const,
    movedTo: 'Done', by: { accountId: 'a1', displayName: 'Léa M.' }, at: 100,
  };
  const other = { movedTo: 'Done', by: { accountId: 'b2', displayName: 'Sam K.' }, at: 200 };

  it('binds jira_cp4_proposals with no payload', async () => {
    const api = await import('./api');
    calls.length = 0;
    await api.jiraCp4Proposals();
    expect(calls).toEqual([{ cmd: 'jira_cp4_proposals', args: undefined }]);
  });

  it('a cp4.proposal event sets the entry, keyed by the ticket uid', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ cp4: {}, work: {} });
    useJiraStore.getState().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal });
    expect(useJiraStore.getState().cp4[UID]).toEqual({ site: SITE, ticketId: '10042', key: 'ORB-412', proposal });
  });

  it('null without otherMove withdraws; null with otherMove keeps the note and the key', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ cp4: {}, work: {} });
    const st = () => useJiraStore.getState();
    st().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal });
    st().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal: null, otherMove: other });
    expect(st().cp4[UID]).toEqual({ site: SITE, ticketId: '10042', key: 'ORB-412', proposal: null, otherMove: other });
    st().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal: null });
    expect(st().cp4[UID]).toBeUndefined();
  });

  it('an otherMove for an unseen ticket takes its key from the work record', async () => {
    const { useJiraStore } = await import('./jiraStore');
    const work = { site: SITE, ticketId: '7', key: 'A-7', sessionIds: [], criteria: [], activeMs: 0, pr: null, lastWrites: [] };
    useJiraStore.setState({ cp4: {}, work: { [`${SITE}/7`]: work } });
    useJiraStore.getState().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '7', proposal: null, otherMove: other });
    expect(useJiraStore.getState().cp4[`${SITE}/7`]).toEqual({ site: SITE, ticketId: '7', key: 'A-7', proposal: null, otherMove: other });
  });

  it('the initial fetch fills the map but never overwrites what an event already set', async () => {
    const { useJiraStore } = await import('./jiraStore');
    useJiraStore.setState({ cp4: {} });
    const st = () => useJiraStore.getState();
    st().applyEvent({ type: 'cp4.proposal', site: SITE, ticketId: '10042', proposal: { ...proposal, at: 300 } });
    st().hydrateCp4([
      { site: SITE, ticketId: '10042', key: 'ORB-412', proposal },
      { site: SITE, ticketId: '9', key: 'ORB-9', proposal: null, otherMove: other },
    ]);
    expect(st().cp4[UID].proposal?.at).toBe(300);
    expect(st().cp4[`${SITE}/9`].otherMove).toEqual(other);
  });

  it('initJiraFeed fetches the proposals only with Jira on, through its one listener', async () => {
    vi.resetModules();
    listens.length = 0;
    calls.length = 0;
    replies = { jira_settings: { ok: true, data: settings }, jira_cp4_proposals: { ok: true, data: [{ site: SITE, ticketId: '1', key: 'ORB-1', proposal: null, otherMove: other }] } };
    const seen: string[] = [];
    const { initJiraFeed, useJiraStore } = await import('./jiraStore');
    initJiraFeed((e) => seen.push(e.type));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(listens).toEqual(['francois://jira/event']);
    expect(calls.map((c) => c.cmd)).toEqual(['jira_settings', 'jira_cp4_proposals']);
    expect(useJiraStore.getState().cp4[`${SITE}/1`]?.key).toBe('ORB-1');
  });

  it('initJiraFeed with Jira off never asks the watch; a null reply is tolerated', async () => {
    vi.resetModules();
    calls.length = 0;
    replies = { jira_settings: { ok: true, data: { ...settings, enabled: false } } };
    const { initJiraFeed, useJiraStore } = await import('./jiraStore');
    initJiraFeed();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.map((c) => c.cmd)).toEqual(['jira_settings']);
    useJiraStore.getState().hydrateCp4(null as unknown as []);
    expect(useJiraStore.getState().cp4).toEqual({});
  });
});
