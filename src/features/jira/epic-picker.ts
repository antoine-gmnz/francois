// jira-epic-cohorte FR-34 – FR-36, brief §72 (Figma 72 `449:47166`, 72a–72e) — the pure half of
// *New task › From a ticket › Epics*: when the tab shows, the epic list in one section per account
// (each filled by its own `jira_epics` answer, as the Tickets tab is — jira-multi-account FR-41/42),
// and the detail: which tickets it takes, why the others are left out, what the launch sends.
// EpicPicker.tsx draws it.

import type { AppError, Result } from '../../../contract/common';
import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { EpicChild, JiraEpicDetail, JiraEpicGroup, JiraEpicStartInput, JiraEpicSummary, JiraEpicsData } from '../../../contract/jira-epic-cohorte';
import type { FleetStep } from '../../../contract/orchestrator';
import { cohorteSlug } from '../../lib/cohorte-jira-link';
import { projectKeyOf } from '../../lib/jira-resolve';
import { isSuperseded } from './superseded';
import { filterTickets } from './ticket-picker';

/** FR-24: an orchestrator takes 1 to 32 tickets. */
export const MAX_EPIC_TICKETS = 32;

/** The roots of the Francois projects mapped in Settings › Jira (in the switcher's scope), that exist. */
export function mappedRootsInScope(
  mappings: readonly { projectId: string }[],
  projects: readonly { id: string; root: string; rootExists: boolean }[],
  scopeId: string | null,
): string[] {
  const ids = new Set(mappings.filter((m) => scopeId === null || m.projectId === scopeId).map((m) => m.projectId));
  return projects.filter((p) => ids.has(p.id) && p.rootExists).map((p) => p.root);
}

/** FR-34: at least one mapped project whose root cohorte detected, with the bridge on. Else no tab. */
export function epicsTabShown(mappedRoots: readonly string[], detections: Readonly<Record<string, CohorteDetection>>, bridgeOn: boolean): boolean {
  return bridgeOn && mappedRoots.some((r) => detections[r]?.state === 'detected');
}

// ---------------------------------------------------------------- the list, per account

export type GroupData = { phase: 'loading' } | { phase: 'ok'; group: JiraEpicGroup } | { phase: 'error'; error: AppError };
/** By connection id. `asked` is the request it waits for, or was filled by. */
export type GroupStates = Readonly<Record<string, { asked: number; data: GroupData }>>;

const LOADING: GroupData = { phase: 'loading' };

export function groupsAsked(states: GroupStates, ids: readonly string[], turn: number): GroupStates {
  return { ...states, ...Object.fromEntries(ids.map((id) => [id, { asked: turn, data: LOADING }])) };
}

const NOT_LISTED: AppError = { code: 'INTERNAL', message: 'this account was not asked.' };

/**
 * Its answer fills the groups that still wait for it, and no other. A superseded error (FRAN-106: a
 * newer request for the same account took its place) is not an answer: the group keeps waiting.
 */
export function groupsAnswered(states: GroupStates, ids: readonly string[], turn: number, answer: Result<JiraEpicsData>): GroupStates {
  const next = { ...states };
  for (const id of ids) {
    if (states[id]?.asked !== turn) continue;
    const g = answer.ok ? answer.data.groups.find((x) => x.connectionId === id) : undefined;
    const error = answer.ok ? (g ? g.error : NOT_LISTED) : answer.error;
    if (error && isSuperseded(error)) continue;
    next[id] = { asked: turn, data: error ? { phase: 'error', error } : { phase: 'ok', group: g! } };
  }
  return next;
}

export interface EpicAccount {
  id: string;
  label: string;
  site: string;
}

export interface EpicSection {
  account: EpicAccount;
  data: GroupData;
  /** Its epics that match the filter. */
  epics: JiraEpicSummary[];
  /** The place of its first one in `rows`. */
  start: number;
}

export interface EpicList {
  sections: EpicSection[];
  rows: JiraEpicSummary[];
  noMatch: boolean;
}

export function epicList(accounts: readonly EpicAccount[], states: GroupStates, query: string): EpicList {
  const filtering = query.trim() !== '';
  const sections: EpicSection[] = [];
  const rows: JiraEpicSummary[] = [];
  for (const account of accounts) {
    const data = states[account.id]?.data ?? LOADING;
    const epics = data.phase === 'ok' ? filterTickets(data.group.epics.map((e) => ({ ...e, key: e.ref.key, summary: e.ref.summary })), query) : [];
    if (filtering && data.phase === 'ok' && epics.length === 0) continue;
    sections.push({ account, data, epics, start: rows.length });
    rows.push(...epics);
  }
  return { sections, rows, noMatch: filtering && sections.length === 0 && accounts.length > 0 };
}

/** The tab's figure: the epics of the groups that arrived; null while none did (72a: no count). */
export function epicCount(states: GroupStates): number | null {
  const read = Object.values(states).filter((s) => s.data.phase === 'ok');
  return read.length === 0 ? null : read.reduce((n, s) => n + (s.data.phase === 'ok' ? s.data.group.epics.length : 0), 0);
}

// ---------------------------------------------------------------- the detail

const takeable = (c: EpicChild): boolean => c.excluded === undefined;

/** FR-35: the takeable tickets ticked, the first 32 by rank when there are more. */
export function initialChoice(children: readonly EpicChild[]): Set<string> {
  return new Set(children.filter(takeable).slice(0, MAX_EPIC_TICKETS).map((c) => c.ref.key));
}

/** 72d: a takeable ticket that cannot be ticked while 32 are. */
export function overLimit(chosen: ReadonlySet<string>, c: EpicChild): boolean {
  return takeable(c) && !chosen.has(c.ref.key) && chosen.size >= MAX_EPIC_TICKETS;
}

/** Ticks or unticks `c`. An excluded ticket, or a 33rd, is refused: the same set comes back. */
export function choose(chosen: ReadonlySet<string>, c: EpicChild, _children: readonly EpicChild[]): Set<string> {
  if (!takeable(c) || overLimit(chosen, c)) return chosen as Set<string>;
  const next = new Set(chosen);
  if (next.has(c.ref.key)) next.delete(c.ref.key);
  else next.add(c.ref.key);
  return next;
}

/** `5 of 7`. */
export function takeCount(chosen: ReadonlySet<string>, children: readonly EpicChild[]): string {
  return `${children.filter((c) => chosen.has(c.ref.key)).length} of ${children.length}`;
}

/** Brief §72: the reason a ticket is left out, after its summary. `projectName` names a Francois project. */
export function exclusionText(c: EpicChild, projectName: (id: string) => string | null): string | null {
  const projectKey = projectKeyOf(c.ref.key);
  switch (c.excluded) {
    case undefined:
      return null;
    case 'done':
      return c.status.category === 'done' ? 'already done in Jira' : 'already delivered by cohorte';
    case 'projectNotMapped':
      return `${projectKey} is not mapped to a project`;
    case 'noCohorte':
      return `${(c.projectId && projectName(c.projectId)) ?? projectKey} has no cohorte`;
    case 'ambiguous':
      return `${projectKey} is mapped from two Jira sites in this project`;
    case 'cohorteReading':
      return 'reading cohorte’s tickets…';
    case 'keyTooLong':
      return 'its key is too long for cohorte';
  }
}

/** A ticket cohorte already has stays takeable, and says where it is: `in cohorte · <stage>`. */
export function filedText(c: EpicChild): string | null {
  return c.filed ? `in cohorte · ${c.filed.stage}` : null;
}

/** FR-36: what leaves the machine, and that nothing starts before the order is approved. */
export function planFooter(chosen: number, total: number, takeableCount: number): string {
  if (takeableCount === 0) return `Nothing to plan: none of these ${total} tickets can be taken.`;
  if (chosen === 0) return 'Tick a ticket to plan. Nothing starts before you approve the order.';
  const what = chosen === 1 ? 'this ticket' : `these ${chosen} tickets`;
  return `Sends the text of ${what} to the orchestrator. Nothing starts before you approve the order.`;
}

/** FR-35: **Plan <KEY>** needs a ticket ticked, a valid cost limit, and an epic nobody conducts yet. */
export function canPlanEpic(d: JiraEpicDetail | null, chosen: ReadonlySet<string>, costProblem: string | null): boolean {
  return !!d && !d.conductedBy && costProblem === null && d.children.some((c) => c.excluded === undefined && chosen.has(c.ref.key));
}

/** The cost limit field: '' = off; else more than $0 and at most $10,000 (FR-13 / §5). */
export function costLimitProblem(text: string): string | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= 10_000 ? null : 'A cost limit is more than $0 and at most $10,000.';
}

/** The orchestrator's name: the epic's summary as a short slug, else its key. */
export function conductorName(d: Pick<JiraEpicDetail, 'ref'>): string {
  const slug = cohorteSlug(d.ref.summary, 40);
  return slug === 'ticket' ? cohorteSlug(d.ref.key, 40) : slug;
}

export interface EpicStartOptions {
  maxParallel: number;
  costBudgetUsd?: number;
  modelId?: string;
}

/** FR-24: the chosen tickets, in Jira's rank order. */
export function startInputOf(d: JiraEpicDetail, chosen: ReadonlySet<string>, o: EpicStartOptions): JiraEpicStartInput {
  return {
    key: d.ref.key,
    ...(d.ref.site && { site: d.ref.site }),
    tickets: d.children.filter((c) => chosen.has(c.ref.key)).map((c) => c.ref.key),
    name: conductorName(d),
    ...(o.modelId && { modelId: o.modelId }),
    maxParallel: o.maxParallel,
    ...(o.costBudgetUsd !== undefined && { costBudgetUsd: o.costBudgetUsd }),
  };
}

/** 72c and the list row: `4 of 11 merged`, over the ticket steps that are not dropped. */
export function conductedSummary(steps: readonly FleetStep[]): { merged: number; planned: number; line: string | null } {
  const planned = steps.filter((s) => s.step.ticket && s.state !== 'dropped');
  const merged = planned.filter((s) => s.state === 'done').length;
  return { merged, planned: planned.length, line: planned.length === 0 ? null : `${merged} of ${planned.length} merged` };
}

/** 72c: a ticket of a conducted epic, as its step stands — or why it is not in the fleet. */
export function conductedState(c: EpicChild, steps: readonly FleetStep[]): { text: string; kind: 'merged' | 'running' | 'waiting' | 'queued' | 'failed' | 'out' } {
  const step = steps.find((s) => s.step.ticket?.ref.key === c.ref.key && s.state !== 'dropped');
  if (!step) return { text: c.excluded ? 'left out' : 'not planned', kind: 'out' };
  switch (step.state) {
    case 'done':
      return { text: 'merged', kind: 'merged' };
    case 'failed':
      return { text: 'failed', kind: 'failed' };
    case 'active':
      return { text: step.cohorte?.phase ?? 'running', kind: step.cohorte?.hold === 'cp0' ? 'waiting' : 'running' };
    default: {
      const after = step.afterKeys.map((k) => steps.find((s) => s.key === k)?.step.ticket?.ref.key).filter(Boolean);
      if (step.cohorte?.hold === 'cp0') return { text: 'waits for your yes', kind: 'waiting' };
      return { text: after.length > 0 ? `after ${after.join(', ')}` : 'queued', kind: 'queued' };
    }
  }
}
