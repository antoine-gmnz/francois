// jira-cohorte-bridge FR-12, FR-21–FR-23 (JI-12, FRAN-39) — the pure half of Settings › Jira ›
// With cohorte: the stage table's rows, its first-use preselection from the workflow's own names,
// the edits, the dropdown's options and when the section shows at all. The core re-validates
// every save (`jira_save_cohorte_settings`) and the mirror (JI-10) reads only saved names.

import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { JiraCohorteSettings, JiraCohorteTable, StageGroup } from '../../../contract/jira-cohorte-bridge';
import type { JiraConnection, JiraConnectionId, JiraProjectMapping, JiraStatus } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { statusOptions } from './jira-settings';

export interface StageRow {
  group: StageGroup;
  /** The cohorte stages of the group, shown mono. */
  stages: string[];
  /** The *also posts* line; null = the group posts nothing (no switch). */
  posts: string | null;
  /** Shown in the column when the group has no switch (intake explains itself). */
  note?: string;
}

/** FR-12, in order. */
export const STAGE_ROWS: readonly StageRow[] = [
  { group: 'intake', stages: ['discussion', 'validate'], posts: null, note: '— the business works in Jira' },
  { group: 'backlog', stages: ['backlog'], posts: null },
  { group: 'working', stages: ['framing', 'building', 'checkpoint'], posts: 'the CP1 plan, as a comment' },
  { group: 'review', stages: ['pr'], posts: 'the PR link' },
  { group: 'acceptance', stages: ['acceptance'], posts: 'the acceptance note, as a comment' },
  { group: 'done', stages: ['done'], posts: null },
  { group: 'rejected', stages: ['rejected', 'abandoned'], posts: 'why, as a comment' },
];

/** FR-12's names to look for, English then the epic's French, compared case-insensitively. */
const NAMES: Record<StageGroup, readonly string[]> = {
  intake: [],
  backlog: ['to do', 'à faire'],
  working: ['in progress', 'en cours'],
  review: ['in review', 'en revue'],
  acceptance: ['acceptance', 'recette'],
  done: ['done', 'terminé'],
  rejected: ["won't do", 'abandonné'],
};

/** FR-12's category fallback — only where a category means the group unambiguously. */
const CATEGORY: Partial<Record<StageGroup, JiraStatus['category']>> = { backlog: 'todo', working: 'inProgress', done: 'done' };

const norm = (s: string) => s.trim().toLowerCase().replace(/’/g, "'");

/**
 * FR-12 first-use defaults: per group, a workflow status whose name equals the English or French
 * default (the workflow's own casing kept), else the only status of the group's category when
 * there is exactly one, else not mirrored. Intake is never mirrored by default.
 */
export function preselectStages(byProject: Record<string, JiraStatus[]>): Record<StageGroup, string | null> {
  const all = Object.values(byProject).flat();
  const out = {} as Record<StageGroup, string | null>;
  for (const { group } of STAGE_ROWS) {
    let pick: string | null = null;
    for (const wanted of NAMES[group]) {
      const hit = all.find((s) => norm(s.name) === wanted);
      if (hit) {
        pick = hit.name;
        break;
      }
    }
    const cat = CATEGORY[group];
    if (pick === null && cat) {
      const names = [...new Set(all.filter((s) => s.category === cat).map((s) => s.name))];
      if (names.length === 1) pick = names[0];
    }
    out[group] = pick;
  }
  return out;
}

// ---------- one table per account (jira-multi-account FR-52) ----------

export type TableUpdate = (t: JiraCohorteTable) => JiraCohorteTable;

/** An account's own table. Nobody saved one: nothing is mirrored, the *also posts* are FR-12's. */
export function tableOf(s: Pick<JiraCohorteSettings, 'tables'>, connectionId: JiraConnectionId): JiraCohorteTable {
  return (
    s.tables.find((t) => t.connectionId === connectionId) ?? {
      connectionId,
      stages: STAGE_ROWS.map((r) => ({ group: r.group, status: null, ...(r.posts === null ? {} : { post: r.group !== 'working' }) })),
      tableSaved: false,
    }
  );
}

/** The settings with one account's table changed; every other one stays as it is. */
export function updateTable(s: JiraCohorteSettings, connectionId: JiraConnectionId, update: TableUpdate): JiraCohorteSettings {
  const next = update(tableOf(s, connectionId));
  const had = s.tables.some((t) => t.connectionId === connectionId);
  return { ...s, tables: had ? s.tables.map((t) => (t.connectionId === connectionId ? next : t)) : [...s.tables, next] };
}

/**
 * The table to SHOW: while it was never saved (`tableSaved` false) and the workflow's names are
 * known, the preselection. It is a draft: `tableSaved` stays false and nothing persists it but the
 * user — **Save** ([`saveTable`]) or an edit of a row on it ([`setStageStatus`]). The mirror uses
 * only saved names (FR-12, jira-tickets §10.10).
 */
export function shownTable(t: JiraCohorteTable, byProject: Record<string, JiraStatus[]> | null): JiraCohorteTable {
  if (t.tableSaved || !byProject || Object.values(byProject).every((l) => l.length === 0)) return t;
  const pre = preselectStages(byProject);
  return { ...t, stages: t.stages.map((m) => ({ ...m, status: pre[m.group] })) };
}

/** FR-12: the user saves the table as shown. */
export function saveTable(t: JiraCohorteTable): JiraCohorteTable {
  return { ...t, tableSaved: true };
}

export function stageStatus(t: JiraCohorteTable, group: StageGroup): string | null {
  return t.stages.find((m) => m.group === group)?.status ?? null;
}

/** A table choice: the row's status (null = not mirrored); marks the table saved. */
export function setStageStatus(t: JiraCohorteTable, group: StageGroup, status: string | null): JiraCohorteTable {
  return { ...t, tableSaved: true, stages: t.stages.map((m) => (m.group === group ? { ...m, status } : m)) };
}

const hasPost = (group: StageGroup) => STAGE_ROWS.some((r) => r.group === group && r.posts !== null);

export function stagePost(t: JiraCohorteTable, group: StageGroup): boolean {
  return hasPost(group) && t.stages.find((m) => m.group === group)?.post === true;
}

/** An *also posts* switch; a group without one is left as it is. */
export function setStagePost(t: JiraCohorteTable, group: StageGroup, on: boolean): JiraCohorteTable {
  if (!hasPost(group)) return t;
  return { ...t, stages: t.stages.map((m) => (m.group === group ? { ...m, post: on } : m)) };
}

/** FR-23 *Post the CP1 plan on the ticket* — the working group's also-posts. */
export function setCp1Plan(t: JiraCohorteTable, on: boolean): JiraCohorteTable {
  return setStagePost(t, 'working', on);
}

export interface StageOption {
  name: string;
  label: string;
}

/**
 * FR-21's dropdown (after *not mirrored*): the union of the mapped workflows' names, each missing
 * one marked *not in <KEY>* (skipped there at runtime, FR-14). A saved name no workflow shows is
 * kept first so the choice is never silently lost.
 */
export function stageOptions(byProject: Record<string, JiraStatus[]> | null, saved: string | null): StageOption[] {
  const keys = byProject ? Object.keys(byProject) : [];
  const label = (name: string, missingIn: string[]) => (missingIn.length ? `${name} — not in ${missingIn.join(', ')}` : name);
  const opts = byProject ? statusOptions(byProject).map((o) => ({ name: o.name, label: label(o.name, o.missingIn) })) : [];
  if (saved !== null && !opts.some((o) => o.name === saved)) opts.unshift({ name: saved, label: label(saved, keys) });
  return opts;
}

// ---------- visibility (FR-21) ----------

/** The roots of the mapped Francois projects — the directories to detect cohorte in. */
export function mappedRoots(mappings: readonly JiraProjectMapping[], projects: readonly ProjectMeta[]): string[] {
  const roots: string[] = [];
  for (const m of mappings) {
    const p = projects.find((x) => x.id === m.projectId);
    if (p && !roots.includes(p.root)) roots.push(p.root);
  }
  return roots;
}

export interface CohorteSectionInfo {
  /** The mapped Francois projects whose cohorte is detected. */
  projects: string[];
  /** Their Jira keys, for the intro's example. */
  keys: string[];
  /** The detected version (the first one), shown instead of the mock's fixed number. */
  version: string | null;
  /** The accounts those projects are mapped with, in the order of the mappings. */
  accounts: JiraConnectionId[];
}

/**
 * FR-21: the section shows iff at least one **mapped** project has cohorte `detected` (which is
 * the `>=4.2.0 <5.0.0` range). Independent of the bridge switch, which lives in the section.
 */
export function cohorteSection(
  mappings: readonly JiraProjectMapping[],
  projects: readonly ProjectMeta[],
  detections: Readonly<Record<string, CohorteDetection>>,
): CohorteSectionInfo | null {
  const info: CohorteSectionInfo = { projects: [], keys: [], version: null, accounts: [] };
  for (const m of mappings) {
    const p = projects.find((x) => x.id === m.projectId);
    const d = p ? detections[p.root] : undefined;
    if (!p || d?.state !== 'detected') continue;
    if (!info.projects.includes(p.name)) info.projects.push(p.name);
    info.keys.push(m.jiraProjectKey);
    if (m.connectionId && !info.accounts.includes(m.connectionId)) info.accounts.push(m.connectionId);
    info.version ??= d.cli?.version ?? null;
  }
  return info.projects.length ? info : null;
}

/**
 * jira-multi-account FR-53: whose tables the section shows, in the accounts' own order. With one
 * account it is that one, as before; with several, those with a project that has cohorte.
 */
export function tableAccounts(info: Pick<CohorteSectionInfo, 'accounts'>, connections: readonly JiraConnection[] | null): JiraConnection[] {
  const all = connections ?? [];
  return all.length === 1 ? [...all] : all.filter((c) => info.accounts.includes(c.id));
}
