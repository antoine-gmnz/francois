// jira-tickets FR-26–FR-29b (JI-7, FRAN-34) — the session panel's Ticket tab, its pure half.
// Everything the tab says is decided here and unit-tested; TicketSection.tsx is DOM assembly.

import type { AppError, SessionMeta, TicketRef } from '../../../contract/common';
import { isTerminalStatus } from '../../../contract/fleet-board';
import type { CriteriaSource, CriterionState, TicketWork } from '../../../contract/jira-tickets';
import type { ReportState } from '../../lib/jiraStore';
import { refUid } from '../../lib/ticket-uid';
import { criteriaCount } from './ticket-roster';

/**
 * FR-26 / FR-27: how one criterion reads.
 *  - `confirmed` — the user ticked it (the only way a criterion is checked);
 *  - `proposed`  — unticked, and a session proposes it as met: it shows **Tick**;
 *  - `unchecked` — unticked, nothing proposed (or a session says *not met*).
 * A proposal is never a tick: `proposed` stays unchecked until the user clicks.
 */
export type CriterionView = 'confirmed' | 'proposed' | 'unchecked';

export function criterionView(c: CriterionState): CriterionView {
  if (c.checked) return 'confirmed';
  return c.proposal?.met ? 'proposed' : 'unchecked';
}

/** `proposed by <session> · <evidence>` (or `not met`), with the session's name resolved. */
export function proposalLine(c: CriterionState, sessions: readonly SessionMeta[]): { by: string; text: string } | null {
  const p = c.proposal;
  if (!p) return null;
  const by = sessions.find((s) => s.id === p.sessionId)?.name ?? 'a removed session';
  const evidence = p.evidence.trim();
  const text = p.met ? evidence || 'met, no evidence given' : evidence ? `not met · ${evidence}` : 'not met';
  return { by, text };
}

/** `n / m` for the header; `0 / 0` when no criteria are known. */
export function criteriaCounter(work: TicketWork | undefined): string {
  const c = criteriaCount(work);
  return c ? `${c.checked} / ${c.total}` : '0 / 0';
}

/** FR-29: **Hand back <KEY>…** turns primary once every criterion is ticked (never with none). */
export function handBackSuggested(work: TicketWork | undefined): boolean {
  const c = criteriaCount(work);
  return c !== null && c.checked === c.total;
}

/** §7 *No criteria found*: where the tab looked. */
export function noCriteriaLine(source: CriteriaSource | undefined): string {
  if (!source) return 'No acceptance criteria known yet.';
  return source.kind === 'section'
    ? `No acceptance criteria found in section "${source.heading}".`
    : `No acceptance criteria found in field ${source.fieldId}.`;
}

/** FR-28: a session on the ticket and how it is doing — `this one`, `running`, `needs you`, `done`, `idle`. */
export interface LinkedSession {
  id: string;
  name: string;
  label: string;
  branch: string | null;
}

export function linkedSessions(all: readonly SessionMeta[], ticket: Pick<TicketRef, 'site' | 'id'>, currentId: string): LinkedSession[] {
  const uid = refUid(ticket);
  return all
    .filter((s) => s.ticket && refUid(s.ticket) === uid)
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((s) => ({ id: s.id, name: s.name, label: s.id === currentId ? 'this one' : sessionWord(s), branch: s.worktree?.branch ?? null }));
}

function sessionWord(s: SessionMeta): string {
  if (s.status === 'awaiting_approval' || s.status === 'awaiting_input') return 'needs you';
  if (s.status === 'running' || s.status === 'starting') return 'running';
  if (isTerminalStatus(s.status)) return s.status === 'error' ? 'failed' : 'done';
  return 'idle';
}

/** FR-28: the branches the ticket's sessions hold, deduplicated, oldest session first. */
export function linkedBranches(linked: readonly LinkedSession[]): string[] {
  return [...new Set(linked.map((l) => l.branch).filter((b): b is string => b !== null))];
}

/**
 * FR-28 *Pull request*: FR-38's lookup (`#128 · open`, JI-8) when the record has one, else the PR
 * open on this session's own branch (the Changes card's lookup), else *none yet*.
 */
export function pullRequestLine(work: TicketWork | undefined, branchPull?: { number: number; state: string } | null): string {
  const pr = work?.pr ?? branchPull;
  return pr ? `#${pr.number} · ${pr.state}` : 'none yet';
}

/**
 * §7 for the tab's read of Jira (`jira_get` on open and on refresh): the line shown when it
 * failed. Local data (checks, links) stays on screen in every case — only the comments and the
 * live status say they are stale.
 */
export function refreshErrorLine(error: AppError, key: string): string {
  switch (error.code) {
    case 'JIRA_TICKET_NOT_FOUND':
      return `${key} no longer exists in Jira (or you lost access).`;
    case 'JIRA_UNREACHABLE':
      return "Not refreshed — couldn't reach Jira.";
    case 'JIRA_NOT_CONNECTED':
      return 'Not refreshed — Jira is not connected.';
    case 'JIRA_PROJECT_NOT_MAPPED':
      return `Not refreshed — ${key.split('-')[0]} is no longer mapped (Settings › Jira).`;
    default:
      return `Not refreshed — ${error.message}`;
  }
}

/** jira-multi-account FR-14: an old ticket whose address gave no site — it is never read from Jira. */
export const UNKNOWN_SITE_LINE = 'The Jira site of this ticket is unknown.';

/** A `superseded` read (JI-2 note 10) is dropped, never shown. */
export function isSuperseded(error: AppError): boolean {
  const d = error.detail as { superseded?: unknown } | undefined;
  return d?.superseded === true;
}

/** FR-27: the one-line notice under the criteria for this session's last *Ask for evidence*. */
export function reportNotice(report: ReportState | undefined, sessionName: string): string | null {
  if (!report) return null;
  switch (report.state) {
    case 'pending':
      return `Asked ${sessionName} for its evidence — waiting for its reply.`;
    case 'done':
      return report.count === 0 ? `${sessionName} proposed nothing.` : null;
    case 'failed':
      return report.reason === 'busy'
        ? `${sessionName} is busy — ask again when its turn ends.`
        : report.reason === 'malformed'
          ? `${sessionName}'s report could not be read — nothing changed.`
          : `${sessionName} answered without a report — nothing changed.`;
  }
}

/**
 * FR-29b: the Ticket tab is the default the FIRST time a ticket session's panel opens. Returns
 * whether to switch, recording the session either way (memory only — the persisted tab is a
 * global preference, so this is per session per app run).
 */
export function takeTicketDefault(seen: Set<string>, sessionId: string | null, hasTicket: boolean): boolean {
  if (sessionId === null || !hasTicket || seen.has(sessionId)) return false;
  seen.add(sessionId);
  return true;
}

/** `Bug · In Progress` under the key — neutral text (design brief: colour is state only). */
export function metaLine(type: string, status: string | null): string {
  return status ? `${type} · ${status}` : type;
}
