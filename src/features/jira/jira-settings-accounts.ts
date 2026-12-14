// jira-multi-account FR-36, FR-39, FR-40 (MJ-6, FRAN-99) — the pure half of Settings › Jira ›
// Accounts: what an account's row says in each state and which action it offers, the connect form,
// the name, and what Remove… announces. JiraAccounts.tsx draws it. An account is told apart by its
// name, never by a colour; with a single one its name shows nowhere.

import type { AppError, SessionMeta } from '../../../contract/common';
import type { JiraConnectInput, JiraConnection, JiraConnectionId, JiraConnectionOptions, JiraProjectRef, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { optionsOf, projectKeyOf, resolveMapping } from '../../lib/jira-resolve';
import { checkedAgo, connectErrorField, connectionView } from './jira-settings';

/**
 * FR-40: *Add a Jira account* waits until MJ-5, MJ-7, MJ-8 and MJ-9 are all on `main`. Whoever
 * merges last turns this on, and then deletes `connectReplacingFirst`, which the page uses until
 * then so that changing the one account's site keeps its mappings (FR-11).
 */
export const SECOND_ACCOUNT_READY: boolean = false;

/** FR-1. */
const MAX_ACCOUNTS = 10;

/** With no account the connect form is the page itself, so there is nothing to add yet. */
export function canAddAccount(count: number, ready: boolean = SECOND_ACCOUNT_READY): boolean {
  return ready && count > 0 && count < MAX_ACCOUNTS;
}

export type AccountAction = 'test' | 'rename' | 'replaceToken' | 'reconnect' | 'disconnect' | 'remove';

export const ACTION_LABEL: Record<AccountAction, string> = {
  test: 'Test',
  rename: 'Rename',
  replaceToken: 'Replace token',
  reconnect: 'Reconnect',
  disconnect: 'Disconnect',
  remove: 'Remove…',
};

export interface AccountRowView {
  /** The plug: connected · refused or unreachable · no token or being checked. */
  tone: 'ok' | 'bad' | 'off';
  title: string;
  /** Beside the name; null with one account, whose detail has it. */
  site: string | null;
  detail: string;
  /** The next useful action. Every other one is in the menu. */
  primary: { action: AccountAction; label: string; disabled: boolean };
  menu: AccountAction[];
}

export interface AccountRowContext {
  several: boolean;
  now: number;
  testing: boolean;
  /** How many Jira projects are read with it. */
  mapped: number;
}

const MENU: readonly AccountAction[] = ['test', 'rename', 'replaceToken', 'disconnect', 'remove'];
const NEEDS_TOKEN: readonly AccountAction[] = ['test', 'replaceToken', 'disconnect'];

export function accountRow(c: JiraConnection, { several, now, testing, mapped }: AccountRowContext): AccountRowView {
  const saved = c.tokenSavedAt !== undefined;
  const checking = testing || c.state === 'checking';
  const refused = c.state === 'signed-out';
  const action: AccountAction = !saved && refused ? 'reconnect' : refused && !checking ? 'replaceToken' : 'test';
  const primary = { action, label: checking ? 'Testing…' : ACTION_LABEL[action], disabled: checking };
  const menu = MENU.filter((a) => a !== action && (saved || !NEEDS_TOKEN.includes(a)) && (several || a !== 'rename'));

  if (!several) {
    const reading = checking ? { ...c, state: 'checking' as const } : c;
    const error = reading.error && { ...reading.error, message: withoutLabel(reading.error.message, c) };
    const v = connectionView({ ...reading, error }, true, now);
    const kept = !saved && mapped > 0 ? keptLine(mapped) : null;
    return { tone: v.tone, title: v.title, site: null, detail: v.detail ?? [c.site, c.email, kept].filter(Boolean).join(' · '), primary, menu };
  }

  const said = (): { tone: AccountRowView['tone']; parts: (string | null)[] } => {
    if (checking) return { tone: 'off', parts: ['checking…'] };
    const ago = checkedAgo(c.checkedAt, now);
    if (c.state === 'connected') return { tone: 'ok', parts: [`connected as ${c.user?.displayName ?? 'you'}`, ago] };
    if (c.state === 'error') return { tone: 'bad', parts: ["couldn't reach Jira", ago] };
    if (saved) return { tone: 'bad', parts: ['Jira refused the saved token', ago] };
    return { tone: 'off', parts: ['no token saved', mapped > 0 ? keptLine(mapped) : null] };
  };
  const { tone, parts } = said();
  return { tone, title: c.label, site: c.site, detail: [c.email, ...parts].filter(Boolean).join(' · '), primary, menu };
}

function keptLine(mapped: number): string {
  return mapped === 1 ? 'its project is kept' : `its ${mapped} projects are kept`;
}

/** The title line with two accounts or more: `3 accounts · 1 needs a new token`. */
export function accountsLine(connections: readonly JiraConnection[]): string {
  const count = (f: (c: JiraConnection) => boolean) => connections.filter(f).length;
  const refused = count((c) => c.state === 'signed-out' && c.tokenSavedAt !== undefined);
  const out = count((c) => c.state === 'signed-out' && c.tokenSavedAt === undefined);
  const down = count((c) => c.state === 'error');
  return [
    `${connections.length} accounts`,
    refused > 0 && `${refused} ${refused === 1 ? 'needs' : 'need'} a new token`,
    out > 0 && `${out} disconnected`,
    down > 0 && `${down} unreachable`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The core names the account in front of its errors (FR-9). A row that already does, or a page with one account, drops it. */
export function withoutLabel(message: string, c: Pick<JiraConnection, 'label'> | undefined): string {
  const prefix = c ? `${c.label}: ` : '';
  return prefix && message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

// ---------------------------------------------------------------- the connect form

export interface ConnectDraft {
  label: string;
  site: string;
  email: string;
  token: string;
}

export const EMPTY_DRAFT: ConnectDraft = { label: '', site: '', email: '', token: '' };

/** What a submit sends, and what the form keeps: everything but the token, whatever Jira answers. */
export function submission(draft: ConnectDraft, connectionId: JiraConnectionId | null): { input: JiraConnectInput; cleared: ConnectDraft } {
  const label = draft.label.trim();
  return {
    input: {
      ...(connectionId ? { connectionId } : label ? { label } : {}),
      site: draft.site.trim(),
      email: draft.email.trim(),
      token: draft.token.trim(),
    },
    cleared: { ...draft, token: '' },
  };
}

export type ConnectField = 'label' | 'site' | 'email' | 'token';

/** A refused connect: under which field, in which words. Nothing was saved in any case. */
export function connectProblem(e: AppError, site: string): { field: ConnectField | null; message: string } {
  const named = connectErrorField(e);
  if (named) return { field: named, message: e.message };
  if (e.code === 'JIRA_NOT_CONNECTED') return { field: 'token', message: `${site} refused this email and token. Nothing was saved.` };
  if (e.code === 'JIRA_UNREACHABLE') return { field: 'site', message: `Couldn't reach ${site}.` };
  return { field: null, message: e.message };
}

/** FR-4: why a name would be refused, or null. The core checks again. */
export function labelProblem(label: string, id: JiraConnectionId, connections: readonly JiraConnection[]): string | null {
  const l = label.trim();
  if (l === '') return 'The name cannot be empty.';
  if ([...l].length > 60) return 'The name is at most 60 characters.';
  const taken = connections.find((c) => c.id !== id && c.label.toLowerCase() === l.toLowerCase());
  return taken ? `Another account is already called ${taken.label}.` : null;
}

// ---------------------------------------------------------------- each account's own settings (FR-38)

type StatusField = 'startStatus' | 'handBackStatus';

const isMapped = (s: JiraSettings, id: JiraConnectionId) => s.mappings.some((m) => m.connectionId === id);

/** A folded block: `In Progress → In Review`, and why its names may be old. */
export function settingsSummary(o: JiraConnectionOptions, c: JiraConnection): string {
  const names = `${o.startStatus ?? 'pick a status'} → ${o.handBackStatus ?? 'pick a status'}`;
  if (c.state === 'error') return `${names} · saved names, unreachable`;
  if (c.state !== 'signed-out') return names;
  return `${names} · saved names, ${c.tokenSavedAt === undefined ? 'disconnected' : 'token refused'}`;
}

/** Open at first: the first account, and those whose tickets still need a status. */
export function opensByDefault(s: JiraSettings, c: JiraConnection, index: number): boolean {
  const o = optionsOf(s, c.id);
  return index === 0 || (isMapped(s, c.id) && (o.startStatus === null || o.handBackStatus === null));
}

/** A transition's line with several accounts, and whether any of them can make it. */
export function transitionLine(s: JiraSettings, connections: readonly JiraConnection[], field: StatusField, otherwise: string): { text: string; possible: boolean } {
  const missing = connections.filter((c) => isMapped(s, c.id) && optionsOf(s, c.id)[field] === null).map((c) => c.label);
  const tail = missing.length > 0 ? `off for ${missing.join(', ')} until one is picked` : otherwise;
  return { text: `To its account's status — ${tail}`, possible: connections.some((c) => optionsOf(s, c.id)[field] !== null) };
}

// ---------------------------------------------------------------- Remove… (FR-8, FR-36)

const REMOVAL_ROWS = 6;

export interface RemovalView {
  title: string;
  rows: { key: string; text: string }[];
  /** Mappings beyond the ones listed. */
  more: number;
  note: string;
  confirm: string;
}

export function removalOf(
  c: JiraConnection,
  ctx: {
    settings: JiraSettings;
    connections: readonly JiraConnection[];
    projects: readonly ProjectMeta[];
    /** The Jira project names this account sees, when read. */
    names: readonly JiraProjectRef[] | undefined;
    sessions: readonly SessionMeta[];
    several: boolean;
  },
): RemovalView {
  const mine = ctx.settings.mappings.filter((m) => m.connectionId === c.id);
  const n = mine.length;
  const going = n === 0 ? 'No mapping is deleted' : n === 1 ? '1 mapping is deleted' : `${n} mappings are deleted`;
  const sessions = ctx.sessions.filter((s) => s.ticket && resolveMapping(ctx.settings, ctx.connections, s.ticket.site, projectKeyOf(s.ticket.key))?.connection.id === c.id).length;
  return {
    title: `Remove ${ctx.several ? c.label : c.site}? ${going}. Sessions stay.`,
    rows: mine.slice(0, REMOVAL_ROWS).map((m) => {
      const name = ctx.names?.find((p) => p.key === m.jiraProjectKey)?.name;
      const to = ctx.projects.find((p) => p.id === m.projectId)?.name ?? 'a missing project';
      return { key: m.jiraProjectKey, text: `${name ? `${name} → ${to}` : to} · ${m.jql === undefined ? 'default query' : 'its own query'}` };
    }),
    more: Math.max(0, n - REMOVAL_ROWS),
    note: [
      'Its statuses and criteria source go too.',
      sessions === 1 && '1 session keeps its ticket and ticked criteria, and no longer reads or writes Jira.',
      sessions > 1 && `${sessions} sessions keep their ticket and ticked criteria, and no longer read or write Jira.`,
      'Nothing changes in Jira.',
      n > 0 && c.tokenSavedAt !== undefined && 'To keep the mappings, use Disconnect.',
    ]
      .filter(Boolean)
      .join(' '),
    confirm: n === 0 ? 'Remove account' : `Remove and delete ${n} ${n === 1 ? 'mapping' : 'mappings'}`,
  };
}
