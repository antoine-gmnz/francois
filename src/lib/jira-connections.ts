// jira-multi-account FR-6 / FR-11 — the list of Jira connections as the store keeps it. Pure: a
// reading can arrive as an event or as an answer, in any order, and `checkedAt` (which only grows
// for one connection) says which one is the fresher.

import type { JiraConnection, JiraConnectionId } from '../../contract/jira-tickets';

/** One connection's reading, from an event or a command's answer: replaces an older one, or adds it. */
export function withReading(list: readonly JiraConnection[] | null, c: JiraConnection): JiraConnection[] {
  const all = list ?? [];
  if (!all.some((x) => x.id === c.id)) return [...all, c];
  return all.map((x) => (x.id === c.id && c.checkedAt >= x.checkedAt ? c : x));
}

/**
 * `jira_status`'s answer: the registry's order, and for each connection the fresher of the two
 * readings — on a tie the held one, since an event may have come while the answer was on its way.
 * A held connection the answer does not know was added since; a removed one never comes back.
 */
export function withStatus(
  list: readonly JiraConnection[] | null,
  answer: readonly JiraConnection[],
  removed: readonly JiraConnectionId[],
): JiraConnection[] {
  const held = list ?? [];
  const known = answer
    .filter((c) => !removed.includes(c.id))
    .map((c) => {
      const h = held.find((x) => x.id === c.id);
      return h && h.checkedAt >= c.checkedAt ? h : c;
    });
  return [...known, ...held.filter((h) => !answer.some((c) => c.id === h.id))];
}

/** FR-11: the connection every surface shows until it handles several. */
export function firstConnection(s: { connections: readonly JiraConnection[] | null }): JiraConnection | null {
  return s.connections?.[0] ?? null;
}

/** More than one account listed in Settings, in any state: from then on a surface names the account. */
export function severalAccounts(connections: readonly JiraConnection[] | null): boolean {
  return (connections?.length ?? 0) > 1;
}
