// jira-multi-account FR-48 (MJ-8, FRAN-101) — the account a ticket's surfaces (the Ticket tab, Hand
// back) name, and what they say when it cannot be used. Pure. It decides nothing: the core
// resolves the ticket's account again before each read and each write.
//
// An account is told by its name, and only when there are several, counted in any state (so a name
// never comes and goes when a token expires). With one account the words are the ones of before.

import type { AppError, JiraSite } from '../../../contract/common';
import type { JiraConnection, JiraSettings } from '../../../contract/jira-tickets';
import { projectKeyOf, resolveMapping } from '../../lib/jira-resolve';
import { refreshErrorLine, UNKNOWN_SITE_LINE } from './ticket-tab';

/** `settings` opens Settings › Jira; `retry` reads the ticket again. */
export interface AccountAction {
  to: 'settings' | 'retry';
  label: string;
}

export interface AccountProblem {
  /** `none`: no account covers the ticket; `unmapped`: the one account does not any more. */
  kind: 'refused' | 'disconnected' | 'unreachable' | 'none' | 'unmapped';
  text: string;
  action: AccountAction | null;
}

export interface TicketAccount {
  /** Null when no account covers the ticket, or while the accounts are not known. */
  connection: JiraConnection | null;
  /** What the account line shows; null = no line (one account). */
  name: string | null;
  site: JiraSite | undefined;
  /** `Antoine G. · Acme`; null = *as you* (one account, or nobody to post). */
  postedAs: string | null;
  problem: AccountProblem | null;
}

const OPEN_SETTINGS: AccountAction = { to: 'settings', label: 'Open Settings › Jira' };
const reconnect = (name: string | null): AccountAction => ({ to: 'settings', label: name ? `Reconnect ${name}` : 'Reconnect' });
const RETRY: AccountAction = { to: 'retry', label: 'Retry' };

const refused = (name: string | null): AccountProblem => ({
  kind: 'refused',
  text: name ? `${name}: Jira refused the saved token.` : 'Jira refused the saved token.',
  action: reconnect(name),
});
const unreachable = (name: string | null, site: string): AccountProblem => ({
  kind: 'unreachable',
  text: name ? `${name}: couldn't reach ${site}.` : `Couldn't reach ${site}.`,
  action: RETRY,
});

function problemOf(c: JiraConnection, name: string | null): AccountProblem | null {
  if (c.state === 'error') return unreachable(name, c.site);
  if (c.state !== 'signed-out') return null;
  if (c.tokenSavedAt !== undefined) return refused(name);
  return { kind: 'disconnected', text: name ? `${name} is disconnected.` : 'Jira is disconnected.', action: reconnect(name) };
}

/** `ticket.key` is the key whose project counts: where the ticket lives now. */
export function ticketAccount(settings: JiraSettings | null, connections: readonly JiraConnection[] | null, ticket: { site?: JiraSite; key: string }): TicketAccount {
  const { site } = ticket;
  const nothing: TicketAccount = { connection: null, name: null, site, postedAs: null, problem: null };
  if (!settings?.enabled || !connections) return nothing;
  if (!site) return { ...nothing, problem: { kind: 'none', text: UNKNOWN_SITE_LINE, action: null } };
  const several = connections.length > 1;
  const project = projectKeyOf(ticket.key);
  const connection = resolveMapping(settings, connections, site, project)?.connection ?? null;
  if (!connection) {
    // The one account is on the ticket's site: it is the mapping that went, as before.
    const unmapped = !several && connections[0]?.site === site;
    const text = unmapped ? `${project} is no longer mapped — Settings › Jira` : `No Jira account covers ${project} on ${site}.`;
    return { ...nothing, name: several ? 'No account' : null, problem: { kind: unmapped ? 'unmapped' : 'none', text, action: OPEN_SETTINGS } };
  }
  const name = several ? connection.label : null;
  const user = connection.user?.displayName;
  return { connection, name, site, postedAs: name && (user ? `${user} · ${name}` : name), problem: problemOf(connection, name) };
}

/** Why no write can go out, known before the click. An unreachable site may answer by then. */
export function accountBlocks(a: TicketAccount): string | null {
  return a.problem && a.problem.kind !== 'unreachable' ? a.problem.text : null;
}

/** Hand back's comment line: a comment is public, so it says again who signs it. */
export function commentSub(a: TicketAccount): string {
  return `Previewed below; posted as ${a.postedAs ?? 'you, not as a bot'}`;
}

/** The line under the Ticket tab's **Hand back <KEY>…**. */
export function footLine(a: TicketAccount): string {
  const suggested = 'Suggested once every criterion is ticked.';
  return a.postedAs && !accountBlocks(a) ? `${suggested} Posts to Jira as ${a.postedAs}.` : suggested;
}

const isOff = (e: AppError): boolean => (e.detail as { disabled?: unknown } | undefined)?.disabled === true;

function errorAction(e: AppError): AccountAction | null {
  if (e.code === 'JIRA_NOT_CONNECTED') return isOff(e) ? null : reconnect(null);
  if (e.code === 'JIRA_PROJECT_NOT_MAPPED') return OPEN_SETTINGS;
  return e.code === 'JIRA_UNREACHABLE' ? RETRY : null;
}

/**
 * What the Ticket tab says of Jira: why its read failed (`error`), or — read once, then the account
 * went — what is wrong with the account. Null when all is well. The criteria, the links and Hand
 * back's pull request are local and stay, whatever this says.
 */
export function accountOfError(a: TicketAccount, error: AppError | null, key: string): Pick<AccountProblem, 'text' | 'action'> | null {
  if (error && !a.site) return { text: UNKNOWN_SITE_LINE, action: null };
  const said = (p: AccountProblem) => ({ text: p.text, action: p.action });
  const named = a.name !== null || a.problem?.kind === 'none';
  if (named) {
    if (a.problem && (error || a.problem.kind !== 'unreachable')) return said(a.problem);
    if (a.name && a.site && error?.code === 'JIRA_NOT_CONNECTED' && !isOff(error)) return said(refused(a.name));
    if (a.name && a.site && error?.code === 'JIRA_UNREACHABLE') return said(unreachable(a.name, a.site));
  }
  return error && { text: refreshErrorLine(error, key), action: errorAction(error) };
}
