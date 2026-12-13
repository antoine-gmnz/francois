// jira-multi-account FR-11 / FR-22 / FR-24.
import { describe, expect, it } from 'vitest';
import type { JiraConnection, JiraProjectMapping, JiraSettings } from '../../contract/jira-tickets';
import { handedOver, optionsOf, optionsOfTicket, projectKeyOf, resolveMapping, withOptions } from './jira-resolve';

const ACME = 'acme.atlassian.net';
const CLIENT = 'client-b.atlassian.net';
const conn = (id: string, site: string): JiraConnection => ({ id, label: id, state: 'connected', transport: 'rest', site, email: `${id}@example.com`, checkedAt: 1 });
const connections = [conn('a', ACME), conn('a2', ACME), conn('b', CLIENT)];
const map = (connectionId: string | undefined, jiraProjectKey: string, projectId: string): JiraProjectMapping => ({
  ...(connectionId && { connectionId }),
  jiraProjectKey,
  projectId,
});
const settings = (over: Partial<JiraSettings> = {}): JiraSettings => ({
  enabled: true,
  mappings: [],
  jql: '',
  branchTemplate: '{key}',
  sessionNameTemplate: '{slug}',
  writes: { startTransition: true, handBackTransition: true, handBackComment: true, worklog: false },
  connections: [],
  ...over,
});

describe('resolveMapping (FR-24)', () => {
  // The same vectors as `resolve_never_falls_back` in src-tauri/src/jira/settings_model.rs.
  const s = settings({ mappings: [map('a', 'WEB', 'p1'), map('b', 'WEB', 'p2'), map('a2', 'DOC', 'p3'), map('gone', 'ORB', 'p4'), map(undefined, 'OLD', 'p5')] });
  it.each([
    [ACME, 'WEB', 'a', 'p1'],
    [CLIENT, 'WEB', 'b', 'p2'],
    [ACME, 'DOC', 'a2', 'p3'],
    [CLIENT, 'DOC', null, null],
    [ACME, 'ORB', null, null],
    [ACME, 'OLD', null, null],
    [undefined, 'WEB', null, null],
    ['', 'WEB', null, null],
    ['other.atlassian.net', 'WEB', null, null],
    [ACME, 'NEW', null, null],
    [ACME, 'web', null, null],
  ])('resolve_never_falls_back: %s %s → %s', (site, key, id, projectId) => {
    const got = resolveMapping(s, connections, site, key);
    expect(got?.connection.id ?? null).toBe(id);
    expect(got?.mapping.projectId ?? null).toBe(projectId);
  });

  it('finds nothing while the connections are not known', () => {
    expect(resolveMapping(s, null, ACME, 'WEB')).toBeNull();
  });

  it('reads the project of a ticket key', () => {
    expect(projectKeyOf('A_1-7')).toBe('A_1');
    expect(projectKeyOf('ORB')).toBe('ORB');
  });
});

describe('options per connection (FR-22)', () => {
  it('reads the defaults without a row, and changes one connection only', () => {
    let s = settings();
    expect(optionsOf(s, 'a')).toEqual({ connectionId: 'a', criteriaSource: { kind: 'section', heading: 'Acceptance criteria' }, startStatus: null, handBackStatus: null });
    s = withOptions(s, 'a', { startStatus: 'En cours' });
    s = withOptions(s, 'b', { startStatus: 'Doing' });
    s = withOptions(s, 'a', { handBackStatus: 'En revue' });
    expect(s.connections.map((o) => [o.connectionId, o.startStatus, o.handBackStatus])).toEqual([
      ['a', 'En cours', 'En revue'],
      ['b', 'Doing', null],
    ]);
  });
});

describe('optionsOfTicket', () => {
  const s = withOptions(withOptions(settings({ mappings: [map('a', 'ORB', 'p1'), map('b', 'WEB', 'p2'), map('a', 'WEB', 'p1')] }), 'a', { handBackStatus: 'En revue' }), 'b', { handBackStatus: 'In Review' });
  const status = (cs: JiraConnection[] | null, site: string | undefined, key: string) => optionsOfTicket(s, cs, { site, key }).handBackStatus;

  it("follows the ticket's own account", () => {
    expect(status(connections, CLIENT, 'WEB-1')).toBe('In Review');
    expect(status(connections, ACME, 'WEB-1')).toBe('En revue');
    expect(status(connections, CLIENT, 'ORB-1')).toBeNull();
  });

  it('before the connections are read, answers only when the key says it all', () => {
    expect(status(null, ACME, 'ORB-1')).toBe('En revue');
    expect(status(null, ACME, 'WEB-1')).toBeNull();
  });
});

describe('handedOver (FR-11)', () => {
  it('gives the mappings, their queries and the options to the new account', () => {
    let s = settings({ mappings: [{ ...map('a', 'ORB', 'p1'), jql: 'x = 1' }, map(undefined, 'OLD', 'p2')] });
    s = withOptions(s, 'a', { startStatus: 'En cours' });
    const next = handedOver(s, 'a', 'b');
    expect(next.mappings).toEqual([{ ...map('b', 'ORB', 'p1'), jql: 'x = 1' }, map(undefined, 'OLD', 'p2')]);
    expect(next.connections).toEqual([{ ...optionsOf(s, 'a'), connectionId: 'b' }]);
  });

  it('never overwrites what the new account already has', () => {
    let s = settings({ mappings: [map('a', 'ORB', 'p1'), map('a', 'DOC', 'p1'), map('b', 'ORB', 'p2')] });
    s = withOptions(withOptions(s, 'a', { startStatus: 'En cours' }), 'b', { startStatus: 'Doing' });
    const next = handedOver(s, 'a', 'b');
    expect(next.mappings).toEqual([map('b', 'DOC', 'p1'), map('b', 'ORB', 'p2')]);
    expect(next.connections.map((o) => o.startStatus)).toEqual(['Doing']);
  });
});
