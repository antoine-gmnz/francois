// jira-tickets §4.5 (JI-5, FRAN-32) — the pure half of New task › From a ticket (Figma 63): the
// segment's state and default (FR-22), the client-side filter and row lines (FR-23), the
// "already worked" status line, the detail pane's draft — brief, short name, branch — and its one
// start write (FR-24, FR-31), and the mapping onto `jira_start` (FR-18). TicketTaskBody.tsx
// renders it; every rule a test can hold lives here.

import type { SessionMeta, TicketRef } from '../../../contract/common';
import { formatRelativeTime, isTerminalStatus } from '../../../contract/fleet-board';
import type { JiraConnection, JiraSettings, JiraStartInput, JiraTicketDetail, JiraTicketSummary, JiraWriteResult } from '../../../contract/jira-tickets';
import type { ProjectId } from '../../../contract/projects';
import { optionsOf, projectKeyOf, resolveMapping } from '../../lib/jira-resolve';
import { refUid } from '../../lib/ticket-uid';
import { sessionStateLabel, stateKindForStatus, type StateKind } from '../../ui/state-kind';
import { nextTicketBranch, renderBranch, renderSessionName } from './jira-settings';

// ---------------------------------------------------------------- segment (FR-22)

export type NewTaskSegment = 'ticket' | 'blank' | 'orchestrator';

/** §7 *More than 50 results*: `of N` only when Jira gave a total beyond the rows shown. */
export function truncatedLine(shown: number, total: number): string {
  const head = total > shown ? `Showing ${shown} of ${total}` : `Showing the first ${shown}`;
  return `${head} — narrow the query in Settings`;
}

/**
 * What the *From a ticket* segment can show. `hidden`: Jira is off (FR-11b) or the settings are
 * not read yet — the segment is not rendered at all. `probing`: on, no connection known yet.
 */
export type JiraSegmentState = 'hidden' | 'probing' | 'signed-out' | 'error' | 'no-mapping' | 'ready';

/**
 * jira-multi-account FR-43, over the accounts that have a mapping in scope (every account when none
 * has): one connected is enough to list, since the others say their own trouble in their sections.
 * `connections`: null until read — `failed` when they could not be; `[]` = no account saved.
 */
export function jiraSegmentState(settings: JiraSettings | null, connections: readonly JiraConnection[] | null, failed = false, scopeId: ProjectId | null = null): JiraSegmentState {
  if (!settings?.enabled) return 'hidden';
  if (!connections) return failed ? 'error' : 'probing';
  const inScope = settings.mappings.filter((m) => scopeId === null || m.projectId === scopeId).map((m) => m.connectionId);
  const used = connections.filter((c) => inScope.includes(c.id));
  const states = (used.length > 0 ? used : connections).map((c) => c.state);
  if (states.includes('connected')) return settings.mappings.length === 0 ? 'no-mapping' : 'ready';
  if (states.includes('checking')) return 'probing';
  return states.includes('error') ? 'error' : 'signed-out';
}

/** [`jiraSegmentState`] when the dialog opens on a ticket: its own account is the one that counts, whatever the active project. */
export function segmentStateFor(state: JiraSegmentState, settings: JiraSettings | null, connections: readonly JiraConnection[] | null, ticket: { site: string; key: string } | undefined): JiraSegmentState {
  if (!ticket || !settings?.enabled) return state;
  return resolveMapping(settings, connections, ticket.site, projectKeyOf(ticket.key))?.connection.state === 'connected' ? 'ready' : state;
}

/** FR-22: the last-used segment; on first use *From a ticket* only when connected and mapped. */
export function defaultSegment(lastUsed: NewTaskSegment | null, state: JiraSegmentState): NewTaskSegment {
  if (lastUsed === 'ticket') return state === 'hidden' ? 'blank' : 'ticket';
  if (lastUsed) return lastUsed;
  return state === 'ready' ? 'ticket' : 'blank';
}

const SEGMENT_KEY = 'francois.newTask.segment';

/** The last-used segment — window chrome, so `localStorage` (the pinned-tabs precedent). */
export function readLastSegment(storage: Pick<Storage, 'getItem'> | null = safeStorage()): NewTaskSegment | null {
  const v = storage?.getItem(SEGMENT_KEY) ?? null;
  return v === 'ticket' || v === 'blank' || v === 'orchestrator' ? v : null;
}

export function writeLastSegment(segment: NewTaskSegment, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(SEGMENT_KEY, segment);
  } catch {
    // quota / private mode — the default rule still applies next time
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Nothing is mapped to the active project, so nothing can be listed for it. */
export function noMappingLine(scopeName: string | null): string {
  return scopeName ? `No Jira project is mapped to ${scopeName}` : 'No Jira project is mapped to a Francois project yet';
}

/** The words the segment shows instead of a list when it cannot list (FR-22, §7). */
export function segmentStateLine(state: JiraSegmentState, site: string | undefined): string {
  switch (state) {
    case 'signed-out':
      return 'Jira is not connected. Connect it in Settings › Jira.';
    case 'error':
      return site ? `Couldn't reach ${site}.` : "Couldn't reach Jira.";
    case 'no-mapping':
      return 'No Jira project is mapped to a Francois project yet.';
    case 'probing':
      return 'Checking the Jira connection…';
    default:
      return '';
  }
}

// ---------------------------------------------------------------- list (FR-23)

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * FR-23: filter the loaded rows by key and summary words, client-side. Every whitespace token
 * must match — the key (as a prefix, case-insensitive) or the start of a summary word. Type and
 * status are not searchable: they are labels, not the ticket's words.
 */
export function filterTickets<T extends Pick<JiraTicketSummary, 'key' | 'summary'>>(tickets: readonly T[], query: string): T[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...tickets];
  return tickets.filter((t) => {
    const key = t.key.toLowerCase();
    const ws = words(t.summary);
    return tokens.every((tok) => key.startsWith(tok) || ws.some((w) => w.startsWith(tok)));
  });
}

/** Line 3 of a Ticket row: `Sprint 42 · 3 pts · orbit`, from what is present (JI-2 note 14). */
export function ticketMetaLine(t: Pick<JiraTicketSummary, 'sprint' | 'points'>, projectName: string | null): string {
  const parts: string[] = [];
  if (t.sprint) parts.push(t.sprint);
  if (t.points !== undefined) parts.push(`${t.points} ${t.points === 1 ? 'pt' : 'pts'}`);
  if (projectName) parts.push(projectName);
  return parts.join(' · ');
}

export interface WorkedLine {
  text: string;
  /** The session's state — the one colour a picker row may carry. */
  kind: StateKind;
  sessionId: string;
}

const URGENCY: Record<StateKind, number> = { approval: 0, question: 0, running: 1, pending: 2, idle: 3, done: 4, failed: 4 };

/**
 * FR-23: the status line of a live session already working this ticket (matched on
 * `ticketUid`, so a moved ticket keeps matching), or null. A session waiting on you wins over a running one.
 */
export function workedLine(ticket: Pick<TicketRef, 'site' | 'id'>, sessions: readonly SessionMeta[], now: number): WorkedLine | null {
  const uid = refUid(ticket);
  const live = sessions.filter((s) => s.ticket && refUid(s.ticket) === uid && !isTerminalStatus(s.status));
  if (live.length === 0) return null;
  const s = [...live].sort((a, b) => URGENCY[stateKindForStatus(a.status)] - URGENCY[stateKindForStatus(b.status)])[0];
  const kind = stateKindForStatus(s.status);
  const since = kind === 'running' ? s.startedAt : s.lastActivityAt;
  return { text: `${s.name} · ${sessionStateLabel(s.status).toLowerCase()} ${formatRelativeTime(since, now)}`, kind, sessionId: s.id };
}

/** `↑/↓` move the cursor, `⏎` selects, `/` focuses the filter. */
export type ListAction = 'up' | 'down' | 'select' | 'filter';

/**
 * Where the key landed: the filter box, the listbox (or nothing focused), another text field,
 * or any other control (the brief, a switch, the model menu, a segment tab).
 */
export type KeyScope = 'filter' | 'list' | 'field' | 'other';

/**
 * The list keys act only from the filter or the list: `↑/↓/⏎` anywhere else belong to the control
 * that has focus (the brief scrolls, a menu moves, a button presses). `/` jumps to the filter from
 * anywhere but a text field.
 */
export function listKey(e: { key: string; scope: KeyScope }): ListAction | null {
  if (e.key === '/') return e.scope === 'list' || e.scope === 'other' ? 'filter' : null;
  if (e.scope !== 'filter' && e.scope !== 'list') return null;
  if (e.key === 'ArrowDown') return 'down';
  if (e.key === 'ArrowUp') return 'up';
  if (e.key === 'Enter') return 'select';
  return null;
}

export function moveCursor(cursor: number, delta: number, length: number): number {
  if (length === 0) return -1;
  return Math.min(length - 1, Math.max(0, cursor + delta));
}

// ---------------------------------------------------------------- detail (FR-24)

export interface StartWritePlan {
  /** False when Settings turned the write off or picked no status: the row is not drawn. */
  shown: boolean;
  /** The workflow lacks the status (FR-33): drawn off and disabled, with the reason. */
  disabled: boolean;
  defaultOn: boolean;
  from: string;
  to: string;
  note: string | null;
}

/**
 * FR-24 / FR-31: the one start write. A preview that is `available: false` with no
 * reason (JI-2 note 3) while the core still runs the write by the saved name (JI-4 note 8), so
 * only `notInWorkflow` disables it; `already` defaults it off (FR-21).
 */
export function startWritePlan(settings: JiraSettings, connections: readonly JiraConnection[] | null, detail: JiraTicketDetail): StartWritePlan {
  const w = settings.writes;
  // `detail.connectionId` read the ticket; moved, it is written by the account of where it lives now (FR-47).
  const writer = resolveMapping(settings, connections, detail.site, projectKeyOf(detail.key))?.connection.id;
  const { startStatus } = optionsOf(settings, writer ?? detail.connectionId);
  const preview = detail.transitions.start;
  const to = preview.to || startStatus || '';
  const base = { from: preview.from, to };
  if (!w.startTransition || !startStatus) return { shown: false, disabled: true, defaultOn: false, ...base, note: null };
  if (preview.reason === 'notInWorkflow') {
    const project = detail.key.split('-')[0];
    return { shown: true, disabled: true, defaultOn: false, ...base, note: `${project} has no "${to}" — skipped` };
  }
  if (preview.reason === 'already') return { shown: true, disabled: false, defaultOn: false, ...base, note: `Already ${to}` };
  return { shown: true, disabled: false, defaultOn: true, ...base, note: null };
}

export interface TicketDraft {
  brief: string;
  sessionName: string;
  branch: string;
  /** A branch edited by hand no longer follows the short name. */
  branchTouched: boolean;
}

/**
 * FR-24 defaults. FR-21: a ticket already worked (sessions matched on `ticketUid`) defaults to the
 * first session's branch with `-2` (`-3`, …) — the template's branch is checked out there — and
 * that branch no longer follows the short name.
 */
export function ticketDraft(detail: JiraTicketDetail, settings: JiraSettings, sessions: readonly SessionMeta[] = []): TicketDraft {
  const sessionName = renderSessionName(settings.sessionNameTemplate, detail);
  const uid = refUid(detail);
  const worked = sessions.filter((s) => s.ticket && refUid(s.ticket) === uid && s.worktree?.branch).sort((a, b) => a.startedAt - b.startedAt);
  if (worked.length > 0) {
    const taken = sessions.map((s) => s.worktree?.branch).filter((b): b is string => !!b);
    return { brief: detail.brief, sessionName, branch: nextTicketBranch(worked[0].worktree!.branch, taken), branchTouched: true };
  }
  return { brief: detail.brief, sessionName, branch: renderBranch(settings.branchTemplate, detail, sessionName), branchTouched: false };
}

/** FR-24: editing the short name re-renders `{slug}` in the branch unless it was edited by hand. */
export function withSessionName(draft: TicketDraft, detail: JiraTicketDetail, settings: JiraSettings, sessionName: string): TicketDraft {
  return {
    ...draft,
    sessionName,
    branch: draft.branchTouched ? draft.branch : renderBranch(settings.branchTemplate, detail, sessionName),
  };
}

export const BRIEF_MAX_BYTES = 64 * 1024;

/** FR-18: 1 B–64 KiB, measured in UTF-8 bytes (what the core counts). */
export function briefProblem(brief: string): string | null {
  const bytes = new TextEncoder().encode(brief).length;
  if (brief.trim() === '') return 'The brief cannot be empty.';
  if (bytes > BRIEF_MAX_BYTES) return `Brief is too long (${Math.ceil(bytes / 1024)} KiB / 64)`;
  return null;
}

/** FR-18: the short name is 1–60 characters. */
export function sessionNameProblem(name: string): string | null {
  const n = [...name.trim()].length;
  if (n === 0) return 'The session needs a name.';
  if (n > 60) return 'The session name is at most 60 characters.';
  return null;
}

/** FR-19: the tiny ref the session carries. */
export function ticketRef(d: Pick<JiraTicketDetail, 'id' | 'site' | 'key' | 'url' | 'summary' | 'type'>): TicketRef {
  return { id: d.id, key: d.key, url: d.url, summary: d.summary, type: d.type, site: d.site };
}

/**
 * The ticket → `jira_start` mapping (FR-18; the ticket's "→ SessionCreateInput", JI-4 note 1).
 * The write is sent only when the row is shown, enabled and ticked: an unticked write never
 * reaches the core. The model is sent only when changed from the project default.
 */
export function startInput(
  detail: JiraTicketDetail,
  draft: TicketDraft,
  model: { modelId: string; modelTouched: boolean },
  plan: StartWritePlan,
  startTicked: boolean,
): JiraStartInput {
  return {
    ticket: ticketRef(detail),
    brief: draft.brief,
    branch: draft.branch.trim(),
    sessionName: draft.sessionName.trim(),
    modelId: model.modelTouched && model.modelId ? model.modelId : undefined,
    startTransition: plan.shown && !plan.disabled && startTicked,
  };
}

/** `KEY · Acme · Bug · High · reported by Léa M. · 2d ago` (FR-24), neutral text only. `account`: its name, when there are several. */
export function detailMetaLine(d: JiraTicketDetail, now: number, account: string | null = null): string {
  const parts = account ? [account, d.type] : [d.type];
  if (d.priority) parts.push(d.priority);
  if (d.reporter) parts.push(`reported by ${d.reporter.displayName}`);
  const age = formatRelativeTime(d.createdAt, now);
  parts.push(age === 'now' ? 'just now' : `${age} ago`);
  return parts.join(' · ');
}

/**
 * The start write's result, as a toast once the session exists (§7 *Jira unreachable*): only a
 * failure is news — done is what the user asked for, a skip was shown before the click. Retry
 * belongs to JI-8's write path; this line says what happened.
 */
export function startWriteToast(key: string, writes: readonly JiraWriteResult[]): string | null {
  const failed = writes.find((w) => w.kind === 'startTransition' && w.outcome === 'failed');
  if (!failed) return null;
  const why = failed.error?.message ? ` — ${failed.error.message}` : '';
  return `Session started, but ${key} was not moved in Jira${why}`;
}
