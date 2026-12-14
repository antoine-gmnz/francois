// jira-tickets FR-30–FR-38 (JI-8, FRAN-35) — the Hand back modal's pure half (Figma 65 / L65).
//
// The plan says which of the four lines are drawn, which are disabled before the click and what
// each defaults to; the input carries ONLY the lines that are drawn, enabled and ticked — an
// unticked write never reaches the core, and the core re-checks every Settings switch anyway
// (`jira/writes.rs`). The run is PR → transition → comment → worklog: the PR line is a session
// turn (create-pr.ts), the other three are one `jira_hand_back` call the core runs in that order.
// A failed line never stops the next; Retry re-sends that line alone.

import type { AppError, Result, TicketIdentity } from '../../../contract/common';
import type {
  JiraHandBackData,
  JiraHandBackInput,
  JiraSettings,
  JiraTicketDetail,
  JiraWriteKind,
  JiraWriteResult,
} from '../../../contract/jira-tickets';
import { accountBlocks, type TicketAccount } from './ticket-account';

export type HandBackLineId = 'pr' | 'transition' | 'comment' | 'worklog';
export const LINE_ORDER: readonly HandBackLineId[] = ['pr', 'transition', 'comment', 'worklog'];

export interface KnownPr {
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged' | 'draft';
}

export interface LinePlan {
  /** False ⇒ the line is not drawn (its Settings switch is off, or Jira is off). */
  shown: boolean;
  /** Drawn, but cannot run (and is never sent): `note` says why. */
  disabled: boolean;
  defaultOn: boolean;
  note: string | null;
}

export interface HandBackPlan {
  pr: LinePlan;
  transition: LinePlan & { from: string; to: string };
  comment: LinePlan;
  worklog: LinePlan;
}

const hidden: LinePlan = { shown: false, disabled: true, defaultOn: false, note: null };

function projectOf(key: string): string {
  const i = key.lastIndexOf('-');
  return i > 0 ? key.slice(0, i) : key;
}

/**
 * FR-36 / §7. `detailError` is `jira_get`'s error code when the detail could not be read: a deleted
 * ticket (`JIRA_TICKET_NOT_FOUND`) disables every write; an unreachable Jira does not (the lines
 * fail and stay retryable).
 */
export function handBackPlan(
  settings: JiraSettings,
  /** The one picked for the ticket's own account (`optionsOfTicket`). */
  handBackStatus: string | null,
  key: string,
  detail: (Pick<JiraTicketDetail, 'transitions'> & Partial<Pick<JiraTicketDetail, 'movedTo'>>) | null,
  existingPr: KnownPr | null,
  detailError: string | null = null,
  /** The ticket's account (jira-multi-account FR-48). Without one, the key alone is checked. */
  account: TicketAccount | null = null,
): HandBackPlan {
  // A closed, unmerged PR does not count: the line opens a new one.
  if (existingPr?.state === 'closed') existingPr = null;
  const pr: LinePlan = existingPr
    ? { shown: true, disabled: true, defaultOn: false, note: `PR #${existingPr.number} already ${existingPr.state}` }
    : { shown: true, disabled: false, defaultOn: true, note: null };
  const w = settings.writes;
  const preview = detail?.transitions.handBack;
  const to = preview?.to || handBackStatus || '';
  const from = preview?.from ?? '';
  if (!settings.enabled) {
    return { pr, transition: { ...hidden, from, to }, comment: hidden, worklog: hidden };
  }
  // §7 *moved*: the writes target the issue id, so the project that counts is where it lives now.
  const project = projectOf(detail?.movedTo ?? key);
  const mapped = account?.connection ? true : settings.mappings.some((m) => m.jiraProjectKey === project);
  const blocked =
    (account && accountBlocks(account)) ??
    // The core answers for the ticket's site too, which a key alone does not say.
    (!mapped || detailError === 'JIRA_PROJECT_NOT_MAPPED'
      ? `${project} is no longer mapped — Settings › Jira`
      : detailError === 'JIRA_TICKET_NOT_FOUND'
        ? `${key} no longer exists in Jira (or you lost access)`
        : null);
  const line = (on: boolean, defaultOn: boolean): LinePlan =>
    !on ? hidden : blocked ? { shown: true, disabled: true, defaultOn: false, note: blocked } : { shown: true, disabled: false, defaultOn, note: null };

  let transition: HandBackPlan['transition'];
  if (!w.handBackTransition || !handBackStatus) transition = { ...hidden, from, to };
  else if (blocked) transition = { ...line(true, false), from, to };
  else if (preview?.reason === 'notInWorkflow')
    transition = { shown: true, disabled: true, defaultOn: false, note: `${project} has no "${to}" — skipped`, from, to };
  else if (preview?.reason === 'already') transition = { shown: true, disabled: false, defaultOn: false, note: `Already ${to}`, from, to };
  // A preview that is `available: false` with no reason (JI-2 note 3) is still runnable.
  else transition = { shown: true, disabled: false, defaultOn: true, note: null, from, to };

  return { pr, transition, comment: line(w.handBackComment, true), worklog: line(w.worklog, false) };
}

export type Ticks = Record<HandBackLineId, boolean>;

export function defaultTicks(plan: HandBackPlan): Ticks {
  return {
    pr: plan.pr.shown && !plan.pr.disabled && plan.pr.defaultOn,
    transition: plan.transition.shown && !plan.transition.disabled && plan.transition.defaultOn,
    comment: plan.comment.shown && !plan.comment.disabled && plan.comment.defaultOn,
    worklog: plan.worklog.shown && !plan.worklog.disabled && plan.worklog.defaultOn,
  };
}

/**
 * The ticks after the plan changed (a read landed): a line the user switched keeps their choice;
 * every other line takes the plan's default. Never re-ticks what the user turned off.
 */
export function mergeTicks(plan: HandBackPlan, current: Ticks | null, touched: ReadonlySet<HandBackLineId>): Ticks {
  const fresh = defaultTicks(plan);
  if (!current) return fresh;
  const out = { ...fresh };
  for (const id of LINE_ORDER) if (touched.has(id)) out[id] = current[id];
  return out;
}

/** A line runs only when drawn, enabled and ticked. */
export function willRun(plan: HandBackPlan, ticks: Ticks, id: HandBackLineId): boolean {
  const p = plan[id];
  return p.shown && !p.disabled && ticks[id];
}

// ---------------------------------------------------------------- comment (FR-34)

export const COMMENT_MAX_BYTES = 16 * 1024;

/**
 * FR-34: the body plus `Pull request: <url>` when a PR is known and the body does not already
 * hold the URL. This exact string is both what the modal shows as "posted" and what is sent:
 * the core posts it byte for byte (build note JI-8/2).
 */
export function composeComment(body: string, prUrl: string | null): string {
  if (!prUrl || body.includes(prUrl)) return body;
  return `${body.replace(/\s+$/, '')}\n\nPull request: ${prUrl}`;
}

export function commentProblem(body: string): string | null {
  if (body.trim() === '') return 'Write the comment, or untick it.';
  if (new TextEncoder().encode(body).length > COMMENT_MAX_BYTES) return 'The comment is over 16 KiB.';
  return null;
}

// ---------------------------------------------------------------- worklog (FR-35)

/**
 * `1h 05m`, `1h05`, `1 h 05`, `65m`, `2h`, `1:05`, a bare number of minutes. Null when unreadable;
 * a parsed value under a minute is returned as is — `worklogProblem` refuses it.
 */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (t === '') return null;
  let m = /^(\d+):([0-5]\d)$/.exec(t);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60;
  m = /^(\d+)$/.exec(t);
  if (m) return Number(m[1]) * 60;
  m = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m?(?:in)?)?$/.exec(t);
  if (m && (m[1] !== undefined || m[2] !== undefined)) return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60;
  return null;
}

/** `1h 05m`; under an hour `25m`. */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

export function worklogProblem(text: string): string | null {
  const s = parseDuration(text);
  if (s === null) return 'Use a duration like 1h 05m.';
  if (s < 60) return 'At least one minute.';
  return null;
}

// ---------------------------------------------------------------- summary line (FR-36)

export interface SummaryFacts {
  criteria?: { met: number; total: number };
  sessions: number;
  files?: { count: number; add: number; del: number };
}

/** `3 / 3 criteria met · 2 sessions · 6 files +97 −31` — only the parts with a real source. */
export function summaryLine(f: SummaryFacts): string {
  const parts: string[] = [];
  if (f.criteria && f.criteria.total > 0) parts.push(`${f.criteria.met} / ${f.criteria.total} criteria met`);
  parts.push(`${f.sessions} session${f.sessions === 1 ? '' : 's'}`);
  if (f.files && f.files.count > 0) parts.push(`${f.files.count} file${f.files.count === 1 ? '' : 's'} +${f.files.add} −${f.files.del}`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------- input (FR-36)

export interface LineValues {
  comment: string;
  worklog: string;
}

/**
 * `jira_hand_back`'s payload for the Jira lines that run — or for the `only` line on Retry.
 * Null when none of them runs (nothing to send). The comment is `composeComment`'d here, so the
 * caller shows exactly this body.
 */
export function handBackInput(
  ids: TicketIdentity & { sessionId: string },
  plan: HandBackPlan,
  ticks: Ticks,
  values: LineValues,
  prUrl: string | null,
  only?: Exclude<HandBackLineId, 'pr'>,
): JiraHandBackInput | null {
  const runs = (id: Exclude<HandBackLineId, 'pr'>) => (only === undefined || only === id) && willRun(plan, ticks, id);
  const input: JiraHandBackInput = { site: ids.site, ticketId: ids.ticketId, sessionId: ids.sessionId };
  if (runs('transition')) input.transition = true;
  if (runs('comment')) input.comment = { body: composeComment(values.comment, prUrl) };
  if (runs('worklog')) {
    const seconds = parseDuration(values.worklog);
    if (seconds !== null && seconds >= 60) input.worklog = { seconds };
  }
  return input.transition || input.comment || input.worklog ? input : null;
}

// ---------------------------------------------------------------- outcomes

export interface LineOutcome {
  outcome: 'running' | 'done' | 'skipped' | 'failed';
  /** The one line under the card: a reason, an error message, the PR found. */
  text: string | null;
  /** The comment line: exactly the body that was sent. */
  posted?: string;
}

const KIND_LINE: Record<JiraWriteKind, HandBackLineId | null> = {
  startTransition: null,
  handBackTransition: 'transition',
  handBackComment: 'comment',
  worklog: 'worklog',
  // jira-cohorte-bridge JI-10: the mirror's writes are not hand-back lines
  mirrorTransition: null,
  mirrorComment: null,
};

export interface OutcomeContext {
  to: string;
  key: string;
  /** The status before the click, when it was read. */
  from?: string;
  /** What to say of a ticket no account covers (jira-multi-account FR-48). */
  unmapped?: string | null;
}

function reasonText(w: JiraWriteResult, { to, key, unmapped }: OutcomeContext): string {
  switch (w.reason) {
    case 'notInWorkflow':
      return `${projectOf(key)} has no "${to}" — skipped`;
    case 'already':
      return `Already ${to}`;
    case 'disabled':
      return 'Turned off in Settings › Jira';
    case 'notMapped':
      return unmapped ?? `${projectOf(key)} is no longer mapped — Settings › Jira`;
    case 'ambiguous':
      return `${projectOf(key)} is mapped from two Jira sites in this cohorte project — Settings › Jira`;
    case 'noStatus':
      return 'No status picked in Settings › Jira';
    default:
      return 'Skipped';
  }
}

/** The core's results, one per line sent; a line sent with no result reads as failed. */
export function outcomesOf(
  input: JiraHandBackInput,
  res: Result<JiraHandBackData> | null,
  ctx: OutcomeContext,
): Partial<Record<HandBackLineId, LineOutcome>> {
  const sent: HandBackLineId[] = [];
  if (input.transition) sent.push('transition');
  if (input.comment) sent.push('comment');
  if (input.worklog) sent.push('worklog');
  const out: Partial<Record<HandBackLineId, LineOutcome>> = {};
  const fail = (error: AppError | undefined, id: HandBackLineId): LineOutcome => {
    const text = error?.message ?? 'Jira did not answer.';
    // Jira refused the account, so nothing moved — which a timeout could not say.
    const still = id === 'transition' && error?.code === 'JIRA_NOT_CONNECTED' && ctx.from ? ` ${ctx.key} is still ${ctx.from}.` : '';
    return { outcome: 'failed', text: text + still };
  };
  for (const id of sent) out[id] = fail(res && !res.ok ? res.error : undefined, id);
  if (res?.ok) {
    for (const w of res.data.writes) {
      const id = KIND_LINE[w.kind];
      if (!id || !sent.includes(id)) continue;
      out[id] =
        w.outcome === 'done'
          ? { outcome: 'done', text: null }
          : w.outcome === 'skipped'
            ? { outcome: 'skipped', text: reasonText(w, ctx) }
            : fail(w.error, id);
    }
  }
  // Only a comment Jira accepted was posted.
  if (input.comment && out.comment?.outcome === 'done') out.comment.posted = input.comment.body;
  return out;
}

export function allSettled(plan: HandBackPlan, ticks: Ticks, outcomes: Partial<Record<HandBackLineId, LineOutcome>>): boolean {
  return LINE_ORDER.every((id) => !willRun(plan, ticks, id) || (outcomes[id] && outcomes[id]!.outcome !== 'running'));
}

// ---------------------------------------------------------------- PR line (FR-36.1, FR-38)

export interface PrLike {
  number: number;
  head: string;
  url: string;
  state: KnownPr['state'];
}

/** FR-38: the newest PR whose head is `branch`. */
export function prForBranch(pulls: readonly PrLike[], branch: string | null | undefined): KnownPr | null {
  if (!branch) return null;
  const mine = pulls.filter((p) => p.head === branch).sort((a, b) => b.number - a.number)[0];
  return mine ? { number: mine.number, url: mine.url, state: mine.state } : null;
}

export interface PrLineDeps {
  /** True when the session is busy right now (create-pr.ts's own check). */
  busy: () => boolean;
  /** Sends the Create PR turn; false when it could not be sent. */
  send: () => Promise<boolean>;
  /** Resolves once the turn it sent has settled. */
  settled: () => Promise<void>;
  lookup: () => Promise<KnownPr | null>;
}

/** FR-36.1 / FR-37: the PR line as a session turn, then FR-38 again. */
export async function runPrLine(
  deps: PrLineDeps,
  names: { session: string; branch: string },
): Promise<{ outcome: LineOutcome; pr: KnownPr | null }> {
  if (deps.busy()) return { outcome: { outcome: 'failed', text: `${names.session} is busy — Retry` }, pr: null };
  if (!(await deps.send())) return { outcome: { outcome: 'failed', text: 'Could not send the Create PR turn.' }, pr: null };
  await deps.settled();
  const pr = await deps.lookup().catch(() => null);
  if (!pr) return { outcome: { outcome: 'failed', text: `No pull request found for ${names.branch}` }, pr: null };
  return { outcome: { outcome: 'done', text: `PR #${pr.number}` }, pr };
}

/**
 * Resolves once the session has been seen busy and then not busy — or, if it never turns busy
 * within `graceMs` of sending, at that point (the turn already finished, or never started).
 */
export function waitSettled(
  isBusy: () => boolean,
  subscribe: (fn: () => void) => () => void,
  graceMs = 3000,
  timeoutMs = 30 * 60 * 1000,
): Promise<void> {
  return new Promise((resolve) => {
    let seenBusy = isBusy();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      unsub();
      clearTimeout(grace);
      clearTimeout(cap);
      resolve();
    };
    const unsub = subscribe(() => {
      if (isBusy()) seenBusy = true;
      else if (seenBusy) finish();
    });
    const grace = setTimeout(() => {
      if (!seenBusy) finish();
    }, graceMs);
    const cap = setTimeout(finish, timeoutMs);
  });
}
