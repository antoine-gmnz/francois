// jira-tickets §4.2 (JI-3, FRAN-30) — the pure half of Settings › Jira: the `{slug}` (FR-15,
// mirrors src-tauri/src/jira/slug.rs), the two templates (FR-10), the mapping-table rules
// (FR-8), the status pickers and their preselection (FR-11), and the connection card's words
// (FR-4, FR-11b). The core re-validates every save; these keep the page honest before it asks.

import type { AppError } from '../../../contract/common';
import type { JiraConnection, JiraProjectMapping, JiraProjectRef, JiraSettings, JiraStatus, JiraTicketGroup } from '../../../contract/jira-tickets';

export const SLUG_MAX = 40;

/** FR-15. */
export function slug(summary: string, key: string): string {
  let s = '';
  let dash = false;
  for (const c of summary.toLowerCase()) {
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
      s += c;
      dash = false;
    } else if (!dash) {
      s += '-';
      dash = true;
    }
  }
  s = s.replace(/^-+|-+$/g, '');
  if (s.length > SLUG_MAX) {
    if (s[SLUG_MAX] === '-') s = s.slice(0, SLUG_MAX);
    else {
      const head = s.slice(0, SLUG_MAX);
      const i = head.lastIndexOf('-');
      s = i >= 0 ? head.slice(0, i) : head;
    }
    s = s.replace(/^-+|-+$/g, '');
  }
  return s || key.toLowerCase().replace(/_/g, '-');
}

/** FR-10 `{type}`: Bug → fix, every other type → feat. */
export function branchType(issueType: string): 'fix' | 'feat' {
  return issueType.trim().toLowerCase() === 'bug' ? 'fix' : 'feat';
}

export interface TemplateTicket {
  key: string;
  type: string;
  summary: string;
}

/** FR-10: the preview's ticket when no list has been fetched yet (mock 63/66). */
export const PREVIEW_TICKET: TemplateTicket = { key: 'ORB-412', type: 'Story', summary: 'OAuth state retry' };

export const DEFAULT_BRANCH_TEMPLATE = '{type}/{key}-{slug}';
export const DEFAULT_SESSION_NAME_TEMPLATE = '{slug}';

const PLACEHOLDERS = {
  branch: ['key', 'type', 'slug'],
  sessionName: ['key', 'type', 'slug', 'summary'],
} as const;

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

/** FR-10: `{slug}` = the summary's slug; `{summary}` verbatim. */
export function renderSessionName(template: string, t: TemplateTicket): string {
  return fill(template, { key: t.key, type: branchType(t.type), slug: slug(t.summary, t.key), summary: t.summary });
}

/** FR-10: `{slug}` = the slug of the **resolved session name**, so an edited short name flows in. */
export function renderBranch(template: string, t: TemplateTicket, sessionName: string): string {
  return fill(template, { key: t.key, type: branchType(t.type), slug: slug(sessionName, t.key) });
}

/**
 * FR-21: the default branch of a second (third, …) session on a ticket — the first session's
 * branch with `-2` (`-3`, …) appended, the first suffix not already `taken`.
 */
export function nextTicketBranch(first: string, taken: readonly string[]): string {
  for (let n = 2; ; n += 1) {
    const candidate = `${first}-${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

/** FR-10: why a template would be refused on save, or null. Same words as the core. */
export function templateProblem(template: string, kind: 'branch' | 'sessionName'): string | null {
  if (template.trim() === '') return 'The template cannot be empty.';
  const allowed: readonly string[] = PLACEHOLDERS[kind];
  let rest = template;
  for (;;) {
    const open = rest.search(/[{}]/);
    if (open < 0) return null;
    if (rest[open] === '}') return 'Unmatched } in the template.';
    const close = rest.indexOf('}', open + 1);
    if (close < 0) return 'Unmatched { in the template.';
    const name = rest.slice(open + 1, close);
    if (!allowed.includes(name)) return `Unknown placeholder {${name}}.`;
    rest = rest.slice(close + 1);
  }
}

// ---------------------------------------------------------------- saving (FR-6)

/** One edit, applied to the latest stored settings (see `serialSaves`). */
export type SettingsUpdate = (s: JiraSettings) => JiraSettings;

/**
 * Edits save when a field is left, so two saves can start from one render (blur a field by
 * clicking a switch). Each update is therefore a function applied to the **latest stored**
 * settings, and saves run one at a time — no edit is ever written over a stale snapshot.
 * `run` resolves what was stored, or null when refused; `latest` reads the stored state.
 */
export function serialSaves<T>(run: (next: T) => Promise<T | null>, latest: () => T | null): (update: (s: T) => T) => Promise<T | null> {
  let chain: Promise<unknown> = Promise.resolve();
  return (update) => {
    const p = chain.then(() => {
      const cur = latest();
      return cur === null ? null : run(update(cur));
    });
    chain = p.catch(() => null);
    return p;
  };
}

/** Where a refused save is shown: the section the core's `detail` points at. */
export function saveErrorField(e: AppError): string {
  const d = (e.detail ?? {}) as { field?: unknown; jiraProjectKey?: unknown };
  // It names a row: one mapping's own query, project or account (jira-multi-account FR-20/FR-21).
  if (typeof d.jiraProjectKey === 'string') return 'mappings';
  if (d.field === 'startStatus' || d.field === 'handBackStatus') return 'writes';
  if (typeof d.field === 'string' && d.field !== 'connections') return d.field;
  return e.code === 'JIRA_JQL_INVALID' ? 'jql' : 'page';
}

// ---------------------------------------------------------------- mappings (FR-8)

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,49}$/;

export function isProjectKey(key: string): boolean {
  return PROJECT_KEY.test(key);
}

/** One row of the table: two accounts may each have a project of the same key (jira-multi-account FR-20). */
export function mappingId(m: JiraProjectMapping): string {
  return `${m.connectionId ?? ''}/${m.jiraProjectKey}`;
}

/** The first rule the table breaks, or null: one Francois project per Jira project. The core knows the sites, and checks again. */
export function mappingProblem(mappings: JiraProjectMapping[], projectIds: string[]): string | null {
  const seen = new Set<string>();
  for (const mp of mappings) {
    if (!isProjectKey(mp.jiraProjectKey)) return `"${mp.jiraProjectKey}" is not a Jira project key.`;
    if (seen.has(mappingId(mp))) return `${mp.jiraProjectKey} is already mapped — a Jira project maps to one Francois project.`;
    seen.add(mappingId(mp));
    if (!projectIds.includes(mp.projectId)) return `${mp.jiraProjectKey} is mapped to a project that no longer exists.`;
  }
  return null;
}

/** Appends `next` unless its Jira project is already mapped (then the same array comes back). */
export function addMapping(mappings: JiraProjectMapping[], next: JiraProjectMapping): JiraProjectMapping[] {
  return mappings.some((mp) => mappingId(mp) === mappingId(next)) ? mappings : [...mappings, next];
}

/** *Map a Jira project*: the projects the user can see, minus the mapped ones. */
export function unmappedProjects(all: JiraProjectRef[], mappings: JiraProjectMapping[]): JiraProjectRef[] {
  const mapped = new Set(mappings.map((mp) => mp.jiraProjectKey));
  return all.filter((p) => !mapped.has(p.key));
}

// ---------------------------------------------------------------- statuses (FR-11)

const HAND_BACK_NAMES = ['in review', 'en revue'];

export interface StatusOption {
  name: string;
  /** Mapped project keys where this name was not seen — shown as *not seen in <KEY>* (the names are sampled, build note JI-3/1). */
  missingIn: string[];
}

/** The union of the mapped projects' status names, in first-seen order. */
export function statusOptions(byProject: Record<string, JiraStatus[]>): StatusOption[] {
  const keys = Object.keys(byProject);
  const names: string[] = [];
  for (const k of keys) for (const s of byProject[k]) if (!names.includes(s.name)) names.push(s.name);
  return names.map((name) => ({ name, missingIn: keys.filter((k) => !byProject[k].some((s) => s.name === name)) }));
}

/**
 * FR-11 preselection — never a runtime guess: start = the only *inProgress* name in the union,
 * hand back = a name equal to *In Review* / *En revue* (case-insensitive); otherwise null, and
 * the write reads *pick a status* until the user picks one.
 */
export function preselectStatuses(byProject: Record<string, JiraStatus[]>): { startStatus: string | null; handBackStatus: string | null } {
  const all = Object.values(byProject).flat();
  const inProgress = [...new Set(all.filter((s) => s.category === 'inProgress').map((s) => s.name))];
  const handBack = all.find((s) => HAND_BACK_NAMES.includes(s.name.trim().toLowerCase()));
  return { startStatus: inProgress.length === 1 ? inProgress[0] : null, handBackStatus: handBack?.name ?? null };
}

/**
 * FR-9's dry-run figure. REST's `POST /search/jql` carries no total (FRAN-29 L8 note 5): a
 * truncated page whose total is just the rows returned reads `50+`, never `50 of 50`.
 */
export function countFigure(total: number, truncated: boolean): string {
  if (truncated && total > 50) return `50 of ${total} results`;
  if (truncated) return `${total}+ results`;
  return `${total} result${total === 1 ? '' : 's'}`;
}

/** What the dry run of the default query says: its figure, or why there is none. */
export type DryRun = { kind: 'count'; figure: string } | { kind: 'refused'; message: string } | { kind: 'error' };

/**
 * One answer per project that uses the default query (jira-multi-account FR-34). It is refused —
 * and not saved — only when Jira refuses it everywhere it answered: one project may lack a field
 * another has (its FR-37).
 */
export function dryRunOf(groups: readonly JiraTicketGroup[]): DryRun {
  const read = groups.filter((g) => !g.error);
  if (read.length === 1) return { kind: 'count', figure: countFigure(read[0].total, read[0].truncated) };
  if (read.length > 1) {
    const total = read.reduce((n, g) => n + g.total, 0);
    return { kind: 'count', figure: `${total}${read.some((g) => g.truncated) ? '+' : ''} result${total === 1 ? '' : 's'}` };
  }
  const refused = groups.find((g) => g.error?.code === 'JIRA_JQL_INVALID')?.error;
  return refused ? { kind: 'refused', message: refused.message } : { kind: 'error' };
}

// ---------------------------------------------------------------- connection (FR-4, FR-11b)

export interface ConnectionView {
  /** ok = green plug; bad = red; off = neutral. Colour is state only. */
  tone: 'ok' | 'bad' | 'off';
  title: string;
  detail: string | null;
  /** What to do next, in words — never a raw error. */
  hint: string | null;
}

export function checkedAgo(checkedAt: number, now: number): string {
  const min = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (min < 1) return 'checked just now';
  if (min < 60) return `checked ${min} min ago`;
  return `checked ${Math.floor(min / 60)} h ago`;
}

/** What the card reads: with no account saved there is only a state. */
export type ConnectionReading = Pick<JiraConnection, 'state' | 'checkedAt'> & Partial<JiraConnection>;

export function connectionView(c: ConnectionReading, enabled: boolean, now: number): ConnectionView {
  if (!enabled) {
    return {
      tone: 'off',
      title: 'Jira is turned off in Francois',
      detail: 'Mappings, options and the saved token are kept. Nothing is read from or written to Jira.',
      hint: null,
    };
  }
  switch (c.state) {
    case 'checking':
      return { tone: 'off', title: 'Checking the connection…', detail: null, hint: null };
    case 'connected':
      return {
        tone: 'ok',
        title: `Connected as ${c.user?.displayName ?? 'you'}`,
        detail: [c.site, c.email, c.tokenSavedAt !== undefined ? `token saved ${savedOn(c.tokenSavedAt)}` : null, checkedAgo(c.checkedAt, now)]
          .filter(Boolean)
          .join(' · '),
        hint: null,
      };
    case 'signed-out':
      return c.tokenSavedAt === undefined
        ? {
            tone: 'off',
            title: 'Jira is not connected',
            detail: null,
            hint: 'Paste an API token from your Atlassian account to connect.',
          }
        : {
            tone: 'bad',
            title: 'Jira refused the saved token',
            detail: null,
            hint: 'It may have expired. Paste a new one.',
          };
    case 'error':
      return {
        tone: 'bad',
        title: "Couldn't reach Jira",
        detail: [c.error?.message, checkedAgo(c.checkedAt, now)].filter(Boolean).join(' · '),
        hint: 'Check your network, then Test.',
      };
  }
}

/** `2026-12-10` — the day a token was saved, in the user's calendar. */
export function savedOn(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** FR-6b: the `detail.field` a refused connect names, when it is one of the form's fields. */
export function connectErrorField(e: { detail?: unknown }): 'site' | 'email' | 'token' | null {
  const f = (e.detail as { field?: unknown } | undefined)?.field;
  return f === 'site' || f === 'email' || f === 'token' ? f : null;
}
