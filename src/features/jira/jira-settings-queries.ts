// jira-multi-account FR-20, FR-21, FR-34, FR-37 (MJ-6, FRAN-99) — the pure half of Settings › Jira ›
// Projects ↔ repositories: the order of the rows, what *Map a Jira project* offers, and the query of
// each mapped project — its count, its check before a save, and the words under it. A row is told by
// `mappingId` (account + key) everywhere: two accounts may each have a project WEB.

import type { AppError, Result } from '../../../contract/common';
import type { JiraConnection, JiraListData, JiraListInput, JiraProjectMapping, JiraProjectRef, JiraSettings, JiraTicketGroup } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { severalAccounts } from '../../lib/jira-connections';
import { countFigure, dryRunOf, mappingId } from './jira-settings';

// ---------------------------------------------------------------- the rows

/** The order of the accounts, then the order they were added; a mapping without an account is last. */
export function orderedMappings(mappings: readonly JiraProjectMapping[], connections: readonly JiraConnection[] | null): JiraProjectMapping[] {
  const all = connections ?? [];
  const place = (m: JiraProjectMapping) => {
    const i = all.findIndex((c) => c.id === m.connectionId);
    return i < 0 ? all.length : i;
  };
  return [...mappings].sort((a, b) => place(a) - place(b));
}

const accountOf = (m: JiraProjectMapping, connections: readonly JiraConnection[]) => connections.find((c) => c.id === m.connectionId);

/** FR-37: the projects this account sees, minus those mapped on its **site** — through it or another. */
export function projectsToOffer(all: readonly JiraProjectRef[], mappings: readonly JiraProjectMapping[], account: JiraConnection, connections: readonly JiraConnection[]): JiraProjectRef[] {
  const taken = new Set(mappings.filter((m) => accountOf(m, connections)?.site === account.site).map((m) => m.jiraProjectKey));
  return all.filter((p) => !taken.has(p.key));
}

/** FR-20's two rules between `next` and the mappings there are, or null. The core checks again. */
export function pairProblem(next: JiraProjectMapping, others: readonly JiraProjectMapping[], connections: readonly JiraConnection[], projects: readonly Pick<ProjectMeta, 'id' | 'name'>[]): string | null {
  const key = next.jiraProjectKey;
  const site = accountOf(next, connections)?.site;
  const same = others.filter((m) => m.jiraProjectKey === key);
  const twin = same.find((m) => accountOf(m, connections)?.site === site);
  if (twin) {
    const through = accountOf(twin, connections);
    return severalAccounts(connections) && through
      ? `${key} on ${site} is already mapped, through ${through.label}.`
      : `${key} is already mapped — a Jira project maps to one Francois project.`;
  }
  const elsewhere = site && same.map((m) => ({ m, c: accountOf(m, connections) })).find(({ m, c }) => c && m.projectId === next.projectId);
  if (!elsewhere) return null;
  return `${projects.find((p) => p.id === next.projectId)?.name ?? 'This project'} already has a ${key} project, from ${elsewhere.c!.site}.`;
}

/** The accounts a row can be read with: those of its site. A mapping without an account may take any. */
export function accountChoices(m: JiraProjectMapping, connections: readonly JiraConnection[]): JiraConnection[] {
  const now = accountOf(m, connections);
  return now ? connections.filter((c) => c.site === now.site) : [...connections];
}

// ---------------------------------------------------------------- the counts (FR-34)

export type RowCount = { kind: 'counting' } | { kind: 'count'; total: number; truncated: boolean } | { kind: 'refused'; message: string } | { kind: 'none' };
/** By `countKey`: a figure belongs to one row **and** one query, so a late answer never lands on another. */
export type RowCounts = Readonly<Record<string, RowCount>>;

export const countKey = (m: JiraProjectMapping, defaultJql: string): string => `${mappingId(m)}\n${m.jql ?? defaultJql}`;

const isSuperseded = (e: AppError) => (e.detail as { superseded?: unknown } | undefined)?.superseded === true;

/** Jira's own words: the core's message has the account's name in front (FR-9). */
export function jiraSaid(e: AppError): string {
  const raw = (e.detail as { message?: unknown } | undefined)?.message;
  return typeof raw === 'string' && raw.trim() !== '' ? raw : e.message;
}

export interface CountAsk {
  input: JiraListInput;
  rows: JiraProjectMapping[];
}

/** The calls that fill the figures still missing: one per account, so that a slow one delays no other. */
export function countsToAsk(mappings: readonly JiraProjectMapping[], defaultJql: string, connections: readonly JiraConnection[], counts: RowCounts): CountAsk[] {
  const missing = (m: JiraProjectMapping) => {
    const c = counts[countKey(m, defaultJql)];
    return !c || c.kind === 'none';
  };
  return connections
    .filter((c) => c.state === 'connected')
    .map((c) => ({ c, rows: mappings.filter((m) => m.connectionId === c.id && missing(m)) }))
    .filter(({ rows }) => rows.length > 0)
    .map(({ c, rows }) => ({ input: { connectionId: c.id, ...(rows.length === 1 && { jiraProjectKey: rows[0].jiraProjectKey }), countOnly: true }, rows }));
}

export function withCounting(counts: RowCounts, rows: readonly JiraProjectMapping[], defaultJql: string): RowCounts {
  return { ...counts, ...Object.fromEntries(rows.map((m) => [countKey(m, defaultJql), { kind: 'counting' as const }])) };
}

/** `answer` is what Jira said of `rows`, each with its own query as it was when it was asked. */
export function withAnswer(counts: RowCounts, rows: readonly JiraProjectMapping[], defaultJql: string, answer: Result<JiraListData>): RowCounts {
  const next = { ...counts };
  for (const m of rows) {
    const g = answer.ok ? groupOf(answer.data.groups, m) : undefined;
    if (g?.error && isSuperseded(g.error)) continue; // the newer request answers for this row
    next[countKey(m, defaultJql)] = !g
      ? { kind: 'none' }
      : !g.error
        ? { kind: 'count', total: g.total, truncated: g.truncated }
        : g.error.code === 'JIRA_JQL_INVALID'
          ? { kind: 'refused', message: jiraSaid(g.error) }
          : { kind: 'none' };
  }
  return next;
}

/** Without the figures still awaited: a check of another query takes the place of a count, which then never answers. */
export function withoutCounting(counts: RowCounts, rows: readonly JiraProjectMapping[], defaultJql: string): RowCounts {
  const keys = rows.map((m) => countKey(m, defaultJql));
  return Object.fromEntries(Object.entries(counts).filter(([k, c]) => c.kind !== 'counting' || !keys.includes(k)));
}

const groupOf = (groups: readonly JiraTicketGroup[], m: JiraProjectMapping) => groups.find((g) => g.connectionId === m.connectionId && g.jiraProjectKey === m.jiraProjectKey);

export function figureOf(count: RowCount | undefined): string {
  if (count?.kind === 'counting') return 'counting…';
  return count?.kind === 'count' ? countFigure(count.total, count.truncated) : 'not counted';
}

/** The Query column: `Default · 6 results`. */
export function queryCell(m: JiraProjectMapping, defaultJql: string, counts: RowCounts): string {
  if (m.connectionId === undefined) return 'Not listed';
  return `${m.jql === undefined ? 'Default' : 'Custom'} · ${figureOf(counts[countKey(m, defaultJql)])}`;
}

/** The figure at the right of the field. */
export function fieldFigure(count: RowCount | undefined, commit: RowCommit | undefined): string {
  if (commit?.kind === 'refused') return 'not saved';
  if (commit?.kind === 'checking') return 'counting…';
  if (commit?.kind === 'unchecked' && count?.kind !== 'count') return 'not checked';
  return figureOf(count);
}

/** The default query's figure: the total over the projects that use it. Null when none does. */
export function defaultCount(mappings: readonly JiraProjectMapping[], defaultJql: string, counts: RowCounts): string | null {
  const users = mappings.filter((m) => m.connectionId !== undefined && m.jql === undefined).map((m) => counts[countKey(m, defaultJql)]);
  if (users.length === 0) return null;
  if (users.some((c) => c?.kind === 'counting')) return 'counting…';
  const read = users.filter((c): c is Extract<RowCount, { kind: 'count' }> => c?.kind === 'count');
  if (read.length === 0) return 'not counted';
  if (read.length === 1) return figureOf(read[0]);
  const total = read.reduce((n, c) => n + c.total, 0);
  return `${total}${read.some((c) => c.truncated) ? '+' : ''} result${total === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------- checking, then saving (FR-37)

type Ask = (input: JiraListInput) => Promise<Result<JiraListData>>;

/** Where the last commit of a query stands; nothing once it is saved. */
export type RowCommit = { kind: 'checking' } | { kind: 'refused'; message: string } | { kind: 'unchecked' };
export type CommitResult = Exclude<RowCommit, { kind: 'checking' }> | { kind: 'saved'; answer?: Result<JiraListData> } | { kind: 'same' } | { kind: 'failed' } | { kind: 'gone' };

/**
 * A row's query, when its field is left: Jira is asked first, and a query it refuses is not saved.
 * When it cannot be asked the query is saved all the same — an account may be disconnected for
 * days. Blank, or the default query itself, gives the row back to the default one.
 */
export async function commitRowQuery(p: {
  mapping: JiraProjectMapping;
  draft: string;
  defaultJql: string;
  connected: boolean;
  ask: Ask;
  /** True once the field was committed again: only the last draft may be saved. */
  stale?: () => boolean;
  /** `gone`: the row is not there any more, so nothing was saved. */
  save: (jql: string | undefined) => Promise<JiraSettings | null | 'gone'>;
}): Promise<CommitResult> {
  const stale = p.stale ?? (() => false);
  const draft = p.draft.trim();
  const jql = draft === '' || draft === p.defaultJql ? undefined : draft;
  if (jql === p.mapping.jql) return { kind: 'same' };
  let answer: Result<JiraListData> | undefined;
  let checked = jql === undefined;
  if (jql !== undefined && p.connected) {
    let g: JiraTicketGroup | undefined;
    // A count of the same row may take its place in the queue: ask again.
    for (let i = 0; i < 3; i++) {
      answer = await p.ask({ jql, connectionId: p.mapping.connectionId, jiraProjectKey: p.mapping.jiraProjectKey });
      if (stale()) return { kind: 'same' };
      g = answer.ok ? groupOf(answer.data.groups, p.mapping) : undefined;
      if (!g?.error || !isSuperseded(g.error)) break;
    }
    if (g?.error?.code === 'JIRA_JQL_INVALID') return { kind: 'refused', message: jiraSaid(g.error) };
    checked = g !== undefined && !g.error;
  }
  const saved = await p.save(jql);
  if (saved === 'gone') return { kind: 'gone' };
  if (!saved) return { kind: 'failed' };
  if (!checked) return { kind: 'unchecked' };
  return answer ? { kind: 'saved', answer } : { kind: 'saved' };
}

/** The settings with the query of `m` changed (`undefined` = the default one); null when that row is gone. */
export function withRowQuery(s: JiraSettings, m: JiraProjectMapping, jql: string | undefined): JiraSettings | null {
  const id = mappingId(m);
  if (!s.mappings.some((x) => mappingId(x) === id)) return null;
  return {
    ...s,
    mappings: s.mappings.map((x) => {
      if (mappingId(x) !== id) return x;
      const { jql: _old, ...rest } = x;
      return jql === undefined ? rest : { ...rest, jql };
    }),
  };
}

/** Where `m` went when its account was changed: FR-20 lets one Francois project hold a key only once. */
export function movedRow(s: JiraSettings, m: JiraProjectMapping): JiraProjectMapping | undefined {
  const row = s.mappings.find((x) => x.jiraProjectKey === m.jiraProjectKey && x.projectId === m.projectId);
  return row && mappingId(row) !== mappingId(m) ? row : undefined;
}

/** The default query runs with several accounts: it is kept unless every one that answered refuses it. */
export async function commitDefaultQuery(p: { jql: string; asks: boolean; ask: Ask; stale?: () => boolean; save: () => Promise<JiraSettings | null> }): Promise<CommitResult> {
  const answer = p.asks ? await p.ask({ jql: p.jql }) : undefined;
  if (p.stale?.()) return { kind: 'same' };
  if (answer?.ok && dryRunOf(answer.data.groups).kind === 'refused') {
    const e = answer.data.groups.find((g) => g.error?.code === 'JIRA_JQL_INVALID')!.error!;
    return { kind: 'refused', message: jiraSaid(e) };
  }
  if (!(await p.save())) return { kind: 'failed' };
  return answer ? { kind: 'saved', answer } : { kind: 'saved' };
}

// ---------------------------------------------------------------- the line under a row

export interface RowLine {
  text: string;
  bad: boolean;
}

const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The line under the query, or under a closed row that needs something. */
export function rowLine(
  m: JiraProjectMapping,
  ctx: { defaultJql: string; count: RowCount | undefined; connections: readonly JiraConnection[]; commit: RowCommit | undefined; open: boolean },
): RowLine | null {
  const account = accountOf(m, ctx.connections);
  const name = account && severalAccounts(ctx.connections) ? account.label : 'Jira';
  if (!account) return { text: `No account reads ${m.jiraProjectKey}. Choose one to list its tickets.`, bad: false };
  if (ctx.open && ctx.commit?.kind === 'refused') return { text: `${sentence(ctx.commit.message)} The last saved query still lists tickets.`, bad: true };
  if (ctx.count?.kind === 'refused') {
    return m.jql === undefined
      ? { text: `${name} refuses the default query. Give this project its own.`, bad: true }
      : { text: `${name} refuses this query: ${sentence(ctx.count.message)}`, bad: true };
  }
  if (!ctx.open) return null;
  if (ctx.commit?.kind === 'unchecked' && ctx.count?.kind !== 'count') return { text: `Saved, not checked: ${name} could not be reached.`, bad: false };
  if (m.jql === undefined) return { text: `Uses the default query. Edit it to give ${m.jiraProjectKey} its own.`, bad: false };
  return { text: `Runs as ${account.email}, in ${m.jiraProjectKey} only. currentUser() is that account.`, bad: false };
}
