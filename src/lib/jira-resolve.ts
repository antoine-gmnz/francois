// jira-multi-account FR-24 — the frontend's copy of the core's resolver (`jira::resolve`, tested on
// the same vectors): which mapping, and so which account, a ticket belongs to. It names the account
// a surface will use and decides nothing: the core resolves again before each read and write.

import type { JiraSite } from '../../contract/common';
import type { JiraCohorteSettings } from '../../contract/jira-cohorte-bridge';
import type { JiraConnection, JiraConnectionId, JiraConnectionOptions, JiraProjectMapping, JiraSettings } from '../../contract/jira-tickets';

export interface ResolvedMapping {
  mapping: JiraProjectMapping;
  connection: JiraConnection;
}

/**
 * The mapping with that key whose connection is on that site, or null. There is no second try: not
 * another account of the site, not the first connection.
 */
export function resolveMapping(
  settings: Pick<JiraSettings, 'mappings'>,
  connections: readonly JiraConnection[] | null,
  site: JiraSite | undefined,
  jiraProjectKey: string,
): ResolvedMapping | null {
  if (!site) return null;
  for (const mapping of settings.mappings) {
    if (mapping.jiraProjectKey !== jiraProjectKey) continue;
    const connection = connections?.find((c) => c.id === mapping.connectionId && c.site === site);
    if (connection) return { mapping, connection };
  }
  return null;
}

/** `ORB-412` → `ORB`. */
export function projectKeyOf(ticketKey: string): string {
  const dash = ticketKey.lastIndexOf('-');
  return dash < 0 ? ticketKey : ticketKey.slice(0, dash);
}

/** FR-22: a connection's options; the defaults when it has no row (or there is no connection). */
export function optionsOf(settings: Pick<JiraSettings, 'connections'>, connectionId: JiraConnectionId | null | undefined): JiraConnectionOptions {
  return (
    settings.connections.find((o) => o.connectionId === connectionId) ?? {
      connectionId: connectionId ?? '',
      criteriaSource: { kind: 'section', heading: 'Acceptance criteria' },
      startStatus: null,
      handBackStatus: null,
    }
  );
}

/**
 * The options of the account a saved ticket belongs to. The roster draws before any connection is
 * read: until then the only mapping of that key answers, and nothing does when two have it.
 */
export function optionsOfTicket(
  settings: JiraSettings,
  connections: readonly JiraConnection[] | null,
  ticket: { site?: JiraSite; key: string },
): JiraConnectionOptions {
  const key = projectKeyOf(ticket.key);
  if (connections) return optionsOf(settings, resolveMapping(settings, connections, ticket.site, key)?.connection.id);
  const rows = settings.mappings.filter((m) => m.jiraProjectKey === key);
  return optionsOf(settings, rows.length === 1 ? rows[0].connectionId : null);
}

/** The settings with one connection's options changed, its row added when it had none. */
export function withOptions(settings: JiraSettings, connectionId: JiraConnectionId, patch: Partial<Omit<JiraConnectionOptions, 'connectionId'>>): JiraSettings {
  const next = { ...optionsOf(settings, connectionId), ...patch };
  const had = settings.connections.some((o) => o.connectionId === connectionId);
  return {
    ...settings,
    connections: had ? settings.connections.map((o) => (o.connectionId === connectionId ? next : o)) : [...settings.connections, next],
  };
}

/**
 * FR-11: everything of `from` given to `to`, before `from` is removed — on a page that shows one
 * account, a change of account keeps the mappings and the options, as it did when there was only
 * one. What `to` already has stays its own.
 */
export function handedOver(settings: JiraSettings, from: JiraConnectionId, to: JiraConnectionId): JiraSettings {
  const own = settings.mappings.filter((m) => m.connectionId === to).map((m) => m.jiraProjectKey);
  const hasOptions = settings.connections.some((o) => o.connectionId === to);
  return {
    ...settings,
    mappings: settings.mappings
      .filter((m) => m.connectionId !== from || !own.includes(m.jiraProjectKey))
      .map((m) => (m.connectionId === from ? { ...m, connectionId: to } : m)),
    connections: settings.connections
      .filter((o) => o.connectionId !== from || !hasOptions)
      .map((o) => (o.connectionId === from ? { ...o, connectionId: to } : o)),
  };
}

/** [`handedOver`] for the cohorte stage table (FR-52). */
export function tableHandedOver(bridge: JiraCohorteSettings, from: JiraConnectionId, to: JiraConnectionId): JiraCohorteSettings {
  const has = bridge.tables.some((t) => t.connectionId === to);
  return {
    ...bridge,
    tables: bridge.tables.filter((t) => t.connectionId !== from || !has).map((t) => (t.connectionId === from ? { ...t, connectionId: to } : t)),
  };
}
