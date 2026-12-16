// jira-multi-account FR-41–FR-45 (MJ-7, FRAN-100) — the pure half of New task › From a ticket's list
// (Figma 77 `466:56237`, 77a–77d): one section per mapped Jira project, filled by the answer of its
// own account, and one list across them for the filter, the cursor and the selection. A ticket is told
// by its uid (site + id): `WEB-12` of two sites is two rows. TicketPickerSections.tsx draws it.

import type { AppError, Result } from '../../../contract/common';
import type { JiraConnection, JiraConnectionId, JiraListData, JiraSettings, JiraTicketSummary } from '../../../contract/jira-tickets';
import type { ProjectId } from '../../../contract/projects';
import { severalAccounts } from '../../lib/jira-connections';
import { projectKeyOf } from '../../lib/jira-resolve';
import { refUid } from '../../lib/ticket-uid';
import { mappingId } from './jira-settings';
import { jiraSaid, orderedMappings } from './jira-settings-queries';
import { filterTickets } from './ticket-picker';

/** What one section lists, known before any answer. */
export interface SectionDef {
  /** `mappingId`: account + key. */
  id: string;
  connectionId: JiraConnectionId;
  /** The account's name. */
  account: string;
  site: string;
  jiraProjectKey: string;
  /** The query that runs: its own, else the default one. */
  jql: string;
}

/** The mappings of the active project (null = all), in the order Settings shows them. */
export function sectionsInScope(settings: JiraSettings, connections: readonly JiraConnection[] | null, scopeId: ProjectId | null): SectionDef[] {
  return orderedMappings(settings.mappings, connections).flatMap((m) => {
    const c = connections?.find((x) => x.id === m.connectionId);
    if (!c || (scopeId !== null && m.projectId !== scopeId)) return [];
    return [{ id: mappingId(m), connectionId: c.id, account: c.label, site: c.site, jiraProjectKey: m.jiraProjectKey, jql: m.jql ?? settings.jql }];
  });
}

export type SectionData =
  | { phase: 'loading' }
  | { phase: 'ok'; tickets: JiraTicketSummary[]; total: number; truncated: boolean }
  | { phase: 'error'; error: AppError };

const LOADING: SectionData = { phase: 'loading' };

/** By section id. `asked` is the request it waits for, or was filled by. */
export type SectionStates = Readonly<Record<string, { asked: number; data: SectionData }>>;

/** Request number `turn` was sent for `defs`. */
export function asked(states: SectionStates, defs: readonly SectionDef[], turn: number): SectionStates {
  return { ...states, ...Object.fromEntries(defs.map((d) => [d.id, { asked: turn, data: LOADING }])) };
}

/** Its answer: it fills the sections that still wait for it, and no other. */
export function answered(states: SectionStates, defs: readonly SectionDef[], turn: number, answer: Result<JiraListData>): SectionStates {
  const next = { ...states };
  for (const d of defs) {
    if (states[d.id]?.asked !== turn) continue;
    const g = answer.ok ? answer.data.groups.find((x) => x.connectionId === d.connectionId && x.jiraProjectKey === d.jiraProjectKey) : undefined;
    const error = answer.ok ? (g ? g.error : NOT_LISTED) : answer.error;
    next[d.id] = { asked: turn, data: error ? { phase: 'error', error } : { phase: 'ok', tickets: g!.tickets, total: g!.total, truncated: g!.truncated } };
  }
  return next;
}

const NOT_LISTED: AppError = { code: 'INTERNAL', message: 'its mapping changed.' };

// ---------------------------------------------------------------- one list

export interface ShownSection {
  def: SectionDef;
  data: SectionData;
  /** Its tickets that match the filter. */
  tickets: JiraTicketSummary[];
  /** The place of its first one in `rows`. */
  start: number;
}

export interface ShownList {
  sections: ShownSection[];
  /** Every ticket shown, across the sections: what the arrows run through. */
  rows: JiraTicketSummary[];
  /** A filter that leaves nothing at all. */
  noMatch: boolean;
}

/** `only`: jira-epic-cohorte FR-35 *Ticket by ticket* — the epic's tickets alone, like a filter. */
export function listOf(defs: readonly SectionDef[], states: SectionStates, query: string, only?: (t: JiraTicketSummary) => boolean): ShownList {
  const filtering = query.trim() !== '' || only !== undefined;
  const sections: ShownSection[] = [];
  const rows: JiraTicketSummary[] = [];
  for (const def of defs) {
    const data = states[def.id]?.data ?? LOADING;
    const tickets = data.phase === 'ok' ? filterTickets(data.tickets, query).filter((t) => !only || only(t)) : [];
    if (filtering && data.phase === 'ok' && tickets.length === 0) continue;
    sections.push({ def, data, tickets, start: rows.length });
    rows.push(...tickets);
  }
  return { sections, rows, noMatch: filtering && sections.length === 0 && defs.length > 0 };
}

/** Where the cursor is: on its ticket wherever that moved to, else on the first row; -1 with none. */
export function cursorIn(rows: readonly JiraTicketSummary[], uid: string | null): number {
  if (rows.length === 0) return -1;
  return Math.max(0, uid === null ? 0 : rows.findIndex((t) => refUid(t) === uid));
}

/** FR-45, the roster's `N for you`: the sections that arrived. Null while none did. */
export function arrivedCount(defs: readonly SectionDef[], states: SectionStates): number | null {
  const read = defs.map((d) => states[d.id]?.data).filter((d): d is Extract<SectionData, { phase: 'ok' }> => d?.phase === 'ok');
  return read.length === 0 ? null : read.reduce((n, d) => n + d.tickets.length, 0);
}

// ---------------------------------------------------------------- words

/** The figure of a section head. */
export function sectionCount(data: SectionData): string {
  if (data.phase === 'loading') return '…';
  if (data.phase === 'error') return '—';
  return `${data.tickets.length}${data.truncated ? '+' : ''}`;
}

export interface SectionNotice {
  text: string;
  bad: boolean;
  action: 'retry' | 'reconnect' | 'edit';
}

/** FR-42: what stands in for a section's tickets, and the way out of it. */
export function sectionNotice(def: SectionDef, data: SectionData, connection: JiraConnection | undefined, several: boolean): SectionNotice | null {
  if (data.phase === 'loading') return null;
  if (data.phase === 'ok') return data.tickets.length === 0 ? { text: 'No tickets match this query.', bad: false, action: 'edit' } : null;
  switch (data.error.code) {
    case 'JIRA_NOT_CONNECTED':
      return { ...signedOutLine(connection, several), action: 'reconnect' };
    case 'JIRA_JQL_INVALID':
      return { text: `Jira refused this query: ${jiraSaid(data.error)}`, bad: true, action: 'edit' };
    case 'JIRA_UNREACHABLE':
      return { text: `Couldn't reach ${def.site}.`, bad: true, action: 'retry' };
    default:
      return { text: `Couldn't list ${def.jiraProjectKey}: ${jiraSaid(data.error)}`, bad: true, action: 'retry' };
  }
}

/** Disconnecting is the user's own doing, so it is not an error; a refused token is. */
function signedOutLine(c: JiraConnection | undefined, several: boolean): { text: string; bad: boolean } {
  const name = several ? c?.label : undefined;
  if (c && c.tokenSavedAt === undefined) return { text: `${name ?? 'Jira'} is disconnected.`, bad: false };
  return { text: name ? `Jira refused the token saved for ${name}.` : 'Jira refused the saved token.', bad: true };
}

/** Why the selected ticket could not be read, in the words of its own account. */
export function detailErrorLine(e: AppError, ticket: { key: string; site: string }, connection: JiraConnection | undefined, several: boolean): string {
  switch (e.code) {
    case 'JIRA_TICKET_NOT_FOUND':
      return `${ticket.key} no longer exists in Jira (or you lost access)`;
    case 'JIRA_PROJECT_NOT_MAPPED':
      return `${projectKeyOf(ticket.key)} is not mapped to a project — Settings › Jira`;
    case 'JIRA_NOT_CONNECTED':
      return signedOutLine(connection, several).text;
    default:
      return `Couldn't reach ${ticket.site}.`;
  }
}

/** The line under the list: the query that found `ticket`, with its project when there are several. */
export function queryLine(defs: readonly SectionDef[], ticket: { key: string; site: string } | null): string {
  const def = (ticket && defs.find((d) => d.site === ticket.site && d.jiraProjectKey === projectKeyOf(ticket.key))) ?? defs[0];
  if (!def) return '';
  return defs.length > 1 ? `${def.jiraProjectKey} · ${def.jql}` : def.jql;
}

/** The dialog's head: the only account's site, or how many there are. */
export function siteLine(connections: readonly JiraConnection[] | null): string | null {
  if (severalAccounts(connections)) return `${connections!.length} accounts`;
  return connections?.[0]?.site ?? null;
}
