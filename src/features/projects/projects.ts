// projects — feature-local pure logic (spec §6). The four containment/ordering
// helpers of §5 (isPathInside, resolveProjectForCwd, orderProjects,
// filterSessionsByProject) live in contract/projects.ts and are imported from
// there by the components — never reimplemented here.
//
// This module owns what the contract does not: the localStorage read/write for
// activeProjectId (FR-26), the default-application of FR-21/FR-22, the modal's
// derived copy (standards footer, counts, confirmations) and the small pure
// list edits the standards editor commits.

import type {
    AppError,
    ClaudeRuntime,
    ModelInfo,
    PermissionMode,
    ProjectDefaults,
    ProjectId,
    ResponseMode,
    Result,
    SessionMeta,
} from '../../../contract/common';
import {
    ACTIVE_PROJECT_STORAGE_KEY,
    MAX_RULES,
    MAX_RULE_LENGTH,
    type ProjectMeta,
} from '../../../contract/projects';
import { displayWslCwd } from '../../../contract/wsl-filesystem';
import { filterSessionsInProject } from '../../lib/session-scope';
import { accountIsRetired, profileIsRetired } from '../../lib/runtimeCapability';

// ---------- activeProjectId persistence (FR-26) ----------

/**
 * The restored "All projects | <id>" selection. Guarded exactly like the store's
 * other localStorage reads: a restricted storage environment (or the node test
 * env, which has no localStorage at all) degrades to null = All.
 */
export function loadActiveProjectId(): ProjectId | null {
  try {
    const raw = localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY);
    return raw === null || raw === '' ? null : raw;
  } catch {
    return null;
  }
}

/** null (All projects) removes the key rather than storing a sentinel. */
export function persistActiveProjectId(id: ProjectId | null): void {
  try {
    if (id === null) localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
    else localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, id);
  } catch {
    /* ignore */
  }
}

/**
 * FR-26 / §7 case 16: an id that is not in the fetched list falls back to All —
 * on launch (a restored id naming a removed project) and live (the active
 * project removed from the modal).
 */
export function reconcileActiveProjectId(
  current: ProjectId | null,
  projects: ProjectMeta[],
): ProjectId | null {
  if (current === null) return null;
  return projects.some((p) => p.id === current) ? current : null;
}

// ---------- new-session defaults (FR-21/FR-22) ----------

/** The six new-session fields a project can pre-fill. */
export interface SessionFormValues {
  modelId: string;
  /** '' = the model's own default effort. */
  effort: string;
  permissionMode: PermissionMode;
  runtime: ClaudeRuntime;
  allowGit: boolean;
  /** response-mode FR-17: an absent project default means 'default', never unset. */
  responseMode: ResponseMode;
}

/** What the modal can actually honor right now: the live catalog + this OS. */
export interface DefaultsEnv {
  models: ModelInfo[];
  /** false off Windows — 'wsl' is not offered there (§7 case 24). */
  allowWsl: boolean;
}

/** The pre-feature defaults — what "— none —" resets the form to (FR-22). */
export function baseFormValues(models: ModelInfo[]): SessionFormValues {
  return {
    modelId: models[0]?.id ?? '',
    effort: '',
    permissionMode: 'default',
    runtime: 'native',
    allowGit: false,
    responseMode: 'default',
  };
}

export interface AppliedDefaults {
  values: SessionFormValues;
  /**
   * The project's default modelId when it is no longer in the catalog — the
   * picker fell back to its own default and the modal shows this id dim
   * (§7 case 22). null when the default resolved (or was unset).
   */
  staleModelId: string | null;
}

/**
 * FR-21/FR-22: every default the project declares overwrites the corresponding
 * field; fields it leaves unset keep the pre-feature default. `defaults` null or
 * undefined ⇒ a plain reset to `base` (the "— none —" case).
 *
 * Three edge cases are honored here rather than at render time, so what the user
 * sees is exactly what session_create receives: an unknown model falls back
 * (case 22), an effort the resolved model does not advertise is dropped
 * (case 23), and 'wsl' off Windows falls back to native (case 24).
 */
export function applyProjectDefaults(
  base: SessionFormValues,
  defaults: ProjectDefaults | null | undefined,
  env: DefaultsEnv,
): AppliedDefaults {
  const values: SessionFormValues = { ...base };
  if (!defaults) return { values, staleModelId: null };

  let staleModelId: string | null = null;
  if (defaults.modelId !== undefined) {
    if (env.models.some((m) => m.id === defaults.modelId)) values.modelId = defaults.modelId;
    else staleModelId = defaults.modelId;
  }
  if (defaults.permissionMode !== undefined) values.permissionMode = defaults.permissionMode;
  if (defaults.responseMode !== undefined) values.responseMode = defaults.responseMode;
  if (defaults.runtime !== undefined) {
    values.runtime = defaults.runtime === 'wsl' && !env.allowWsl ? 'native' : defaults.runtime;
  }
  if (defaults.allowGit !== undefined) values.allowGit = defaults.allowGit;
  if (defaults.effort !== undefined) {
    const efforts = env.models.find((m) => m.id === values.modelId)?.efforts ?? [];
    values.effort = efforts.includes(defaults.effort) ? defaults.effort : '';
  }
  return { values, staleModelId };
}

// ---------- switcher (FR-25/FR-29) ----------

export const ALL_PROJECTS_LABEL = 'All projects';

export function switcherLabel(project: ProjectMeta | null): string {
  return project ? project.name : ALL_PROJECTS_LABEL;
}

export interface SwitcherRow {
  /** null = the "All projects" row. */
  id: ProjectId | null;
  name: string;
  /** '' for the All row. */
  root: string;
  missing: boolean;
  selected: boolean;
  /** '✦' on the selected row, '' otherwise (§8 B). */
  mark: string;
}

/** FR-25: All projects, then the list in the order the core returned (FR-5). */
export function buildSwitcherRows(
  projects: ProjectMeta[],
  activeProjectId: ProjectId | null,
): SwitcherRow[] {
  const all: SwitcherRow = {
    id: null,
    name: ALL_PROJECTS_LABEL,
    root: '',
    missing: false,
    selected: activeProjectId === null,
    mark: activeProjectId === null ? '✦' : '',
  };
  return [
    all,
    ...projects.map((p) => ({
      id: p.id,
      name: p.name,
      root: p.root,
      missing: !p.rootExists,
      selected: p.id === activeProjectId,
      mark: p.id === activeProjectId ? '✦' : '',
    })),
  ];
}

/** FR-5 (titlebar-project-switcher) — which tone the title-bar dot wears. */
export type SwitcherDotTone = 'ok' | 'missing' | 'none';

export function switcherDotTone(project: ProjectMeta | null): SwitcherDotTone {
  if (!project) return 'none';
  return project.rootExists ? 'ok' : 'missing';
}

/**
 * FR-6 (titlebar-project-switcher) — the switcher button's `title`: the scoped
 * project's root, else the active session's cwd, else `home`. A WSL cwd
 * renders in its own compact form (`displayWslCwd`) rather than the raw UNC path.
 */
export function switcherTooltip(project: ProjectMeta | null, sessionCwd: string | null, home: string): string {
  const show = (raw: string) => displayWslCwd(raw) ?? raw;
  const head = show(project?.root ?? sessionCwd ?? home);
  // rework-top-bar (design 10a): the session's own path LEFT the bar — it is the
  // least glanceable string in it — and landed here, on the one control it is
  // already scoped by. Only when it differs from the head: a session sitting at
  // the project root would otherwise print the same path twice, and a worktree,
  // which is exactly when the two diverge, is exactly when you want to see both.
  if (sessionCwd === null) return head;
  const tail = show(sessionCwd);
  return tail === head ? head : `${head}\n${tail}`;
}

/** FR-29: the filtered-empty board state names the project. */
export function filteredEmptyLabel(project: ProjectMeta | null): string {
  return project ? `no sessions in ${project.name}` : 'no sessions';
}

// ---------- modal copy (FR-33/FR-34/FR-36) ----------

export function projectCountLabel(n: number): string {
  return `${n} project${n === 1 ? '' : 's'}`;
}

/** FR-34.3 footer: '→ <root>\CLAUDE.md · francois block', in the root's own separator. */
export function standardsFooterPath(root: string): string {
  if (root === '') return '→ CLAUDE.md · francois block';
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const trimmed = root.replace(/[\\/]+$/, '');
  return `→ ${trimmed}${sep}CLAUDE.md · francois block`;
}

/** §7 case 9 — the documented cost of the managed block, stated in the footer. */
export const STANDARDS_FOOTER_NOTE = 'content inside the markers is managed by francois';

/** FR-38: the single explanatory line under Identity for a missing root. */
export const ROOT_MISSING_LINE = 'root missing — fix the path to edit this project';

/** FR-23: the new-session modal's block on a project whose root is gone. */
export const PROJECT_ROOT_MISSING_LINE = 'project root is missing';

export function removeConfirmText(name: string): string {
  return `remove project "${name}"? sessions are kept; CLAUDE.md is not touched`;
}

/** project-groups FR-20: member projects are kept, only ungrouped. */
export function removeGroupConfirmText(name: string): string {
  return `remove group "${name}"? member projects are kept — they are just ungrouped`;
}

/** project-groups FR-21: the Identity Group <select>'s "unset" option. */
export const NO_GROUP_LABEL = '— none —';

/** Abbreviated root for the switcher dropdown and the modal's left list (§8 B/C). */
export function abbreviateRoot(root: string, home: string): string {
  if (home && (root === home || root.startsWith(home + '/') || root.startsWith(home + '\\'))) {
    return '~' + root.slice(home.length);
  }
  return root;
}

/** FR-36: after a removal, select the next row — or the previous one at the end. */
export function nextSelectionAfterRemove(
  projects: ProjectMeta[],
  removedId: ProjectId,
): ProjectId | null {
  const rest = projects.filter((p) => p.id !== removedId);
  if (rest.length === 0) return null;
  const idx = projects.findIndex((p) => p.id === removedId);
  if (idx < 0) return rest[0].id;
  return rest[Math.min(idx, rest.length - 1)].id;
}

// ---------- the defaults form (FR-34.2) ----------

export type DefaultsKey = keyof ProjectDefaults;

export interface FieldOption {
  disabled?: boolean;
  value: string;
  label: string;
}

export interface DefaultFieldDef {
  key: DefaultsKey;
  label: string;
  /** Always opens with { value: '', label: 'inherit' }. */
  options: FieldOption[];
}

/** Only the selected model's advertised efforts are selectable. */
export function effortOptions(models: ModelInfo[], modelId: string): string[] {
  return models.find((m) => m.id === modelId)?.efforts?.slice() ?? [];
}

const PERMISSION_MODES: PermissionMode[] = ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions'];
const RUNTIMES: ClaudeRuntime[] = ['native', 'wsl'];

const INHERIT: FieldOption = { value: '', label: 'inherit' };

/**
 * The slice of `Account` (contract/multi-account.ts) the defaults form needs.
 * Structural on purpose: this module stays free of the multi-account feature so
 * the dependency runs one way only (sessions/accounts import projects, not the
 * reverse).
 *
 * pi-models-metrics FR-4: `kind` is optional and read ONLY to tell whether the
 * default account is a Pi one — the modelId/effort selects below are keyed to
 * a legacy per-account catalog that is always empty for Pi (its own
 * `runtime_models` probe is a different command), so they are hidden rather
 * than rendered as two rows that can only ever offer "inherit".
 */
export interface AccountOptionSource {
  id: string;
  label: string;
  kind?: string;
}

/**
 * The slice of `SessionProfile` (contract/session-profiles.ts) the defaults
 * form needs — structural for the same reason AccountOptionSource is: the
 * dependency runs sessions/profiles → projects, not the reverse (session-profiles
 * FR-20).
 */
export interface ProfileOptionSource {
  id: string;
  name: string;
  kind?: string;
}

/**
 * FR-34.2: uniform selects, every one carrying `inherit` first (which is how
 * a default is cleared — FR-7 replaces the whole defaults object).
 * `allow git` is a select, not a toggle, precisely because it has three states.
 *
 * multi-account FR-20 adds a sixth, `account`, but ONLY once a second account
 * exists: with a single account the control would offer one real choice, and
 * omitting it keeps the pre-multi-account form byte-identical.
 */
export function defaultFieldDefs(
  models: ModelInfo[],
  defaults: ProjectDefaults,
  allowWsl: boolean,
  accounts: AccountOptionSource[] = [],
  profiles: ProfileOptionSource[] = [],
): DefaultFieldDef[] {
  const defaultEffort = models.find(m => m.id === defaults.modelId)?.defaultEffort;
  // pi-models-metrics FR-4: this form's model/effort selects are keyed to the
  // legacy per-account catalog, which is always empty for a Pi account — see
  // AccountOptionSource's own doc comment. DefaultsSection shows the saved
  // `runtimeModel` pair read-only instead (it round-trips untouched either way,
  // since this function simply omits the two keys rather than clearing them).
  const isPiDefaultAccount = accountIsRetired(accounts.find((a) => a.id === defaults.accountId));
  const accountField: DefaultFieldDef[] =
    (accounts.length > 1 || accounts.some((a) => accountIsRetired(a)))
      ? [
          {
            key: 'accountId',
            label: 'account',
            // multi-provider-openai FR-22: every account, endpoint included, is
            // a plain option — multi-provider-endpoint FR-14's disabled block
            // is deleted, not just relaxed.
            options: [INHERIT, ...accounts.map((a) => ({ value: a.id, label: a.label + (accountIsRetired(a) ? ' · Unavailable' : ''), ...(accountIsRetired(a) ? { disabled: true } : {}) }))],
          },
        ]
      : [];
  // session-profiles FR-20: offered whenever at least one profile exists — a
  // single profile is still a real choice, unlike the account field's >1 gate.
  const profileField: DefaultFieldDef[] =
    profiles.length > 0
      ? [
          {
            key: 'profileId',
            label: 'profile',
            options: [INHERIT, ...profiles.map((p) => ({ value: p.id, label: p.name + (profileIsRetired(p) ? ' · Unavailable' : ''), ...(profileIsRetired(p) ? { disabled: true } : {}) }))],
          },
        ]
      : [];
  const modelFields: DefaultFieldDef[] = isPiDefaultAccount
    ? []
    : [
        {
          key: 'modelId',
          label: 'model',
          options: [INHERIT, ...models.map((m) => ({ value: m.id, label: m.label }))],
        },
        {
          key: 'effort',
          label: 'effort',
          options: [{ value: '', label: defaultEffort ? `Model default · ${defaultEffort}` : 'Model default' }, ...effortOptions(models, defaults.modelId ?? '').map((e) => ({ value: e, label: e }))],
        },
      ];
  return [
    ...accountField,
    ...profileField,
    ...modelFields,
    {
      key: 'permissionMode',
      label: 'permission mode',
      options: [INHERIT, ...PERMISSION_MODES.map((m) => ({ value: m, label: m }))],
    },
    {
      key: 'runtime',
      label: 'runtime',
      // wsl is Windows-only (§7 case 24) — the same gate NewSessionModal applies.
      options: [
        INHERIT,
        ...RUNTIMES.filter((r) => r !== 'wsl' || allowWsl).map((r) => ({ value: r, label: r })),
      ],
    },
    {
      key: 'allowGit',
      label: 'allow git',
      options: [INHERIT, { value: 'yes', label: 'yes' }, { value: 'no', label: 'no' }],
    },
  ];
}

/**
 * pi-models-metrics FR-4: the read-only line DefaultsSection shows for a saved
 * Pi `runtimeModel` default — this form's select system is keyed to a legacy
 * `modelId`, which cannot represent an exact provider/model pair, so this is
 * display only (see this feature's handoff for the fuller picker it stands in
 * for). `null` ⇒ no Pi default is saved, same as every other optional default.
 */
export function piRuntimeModelDefaultLabel(defaults: ProjectDefaults): string | null {
  const ref = defaults.runtimeModel;
  return ref ? `${ref.providerId} / ${ref.modelId}` : null;
}

/**
 * pr-142 §C1: whether `fieldDefs` — `defaultFieldDefs`'s own output — is
 * showing the modelId/effort selects. `defaultFieldDefs` omits them for
 * exactly one reason (the default account resolving to Pi), so this is the
 * SAME predicate DefaultsSection's read-only "model (pi)" row must gate on:
 * switching the default account away from Pi has to make the stale row
 * disappear together with the selects it stands in for, not just add them
 * back above it.
 */
export function fieldDefsShowModelSelect(fieldDefs: DefaultFieldDef[]): boolean {
  return fieldDefs.some((f) => f.key === 'modelId');
}

/** The select's current value; '' ⇒ inherit (rendered dim, §8 C). */
export function defaultsSelectValue(defaults: ProjectDefaults, key: DefaultsKey): string {
  if (key === 'allowGit') {
    return defaults.allowGit === undefined ? '' : defaults.allowGit ? 'yes' : 'no';
  }
  const v = defaults[key];
  return v === undefined ? '' : String(v);
}

/**
 * FR-7: `defaults` is replaced wholesale on every update, so a cleared field is
 * expressed by OMITTING it. This returns the next whole object for one edit.
 *
 * pr-142 §C1: `modelId` and `runtimeModel` are mutually exclusive per the
 * contract and `src-tauri/src/project/mod.rs` — nothing else in this editor
 * ever clears a stale `runtimeModel` (or a stale `modelId`/`effort`), so this
 * is the one place that enforces it, on every edit that could create the
 * conflict: committing `modelId` drops `runtimeModel`; committing a Pi
 * `accountId` drops `modelId`/`effort` (the selects that account can never
 * resolve — `fieldDefsShowModelSelect` hides them for the same reason);
 * committing a non-Pi `accountId` drops `runtimeModel` (only a Pi session's
 * "Set as project default" ever writes one).
 */
export function patchDefaults(
  defaults: ProjectDefaults,
  key: DefaultsKey,
  value: string,
  models?: ModelInfo[],
  accounts?: AccountOptionSource[],
): ProjectDefaults {
  const next: ProjectDefaults = { ...defaults };
  if (value === '') {
    delete next[key];
    return next;
  }
  switch (key) {
    case 'modelId':
      next.modelId = value;
      if (models && next.effort && !effortOptions(models, value).includes(next.effort)) delete next.effort;
      delete next.runtimeModel;
      break;
    case 'effort':
      next.effort = value;
      break;
    case 'permissionMode':
      next.permissionMode = value as PermissionMode;
      break;
    case 'runtime':
      next.runtime = value as ClaudeRuntime;
      break;
    case 'allowGit':
      next.allowGit = value === 'yes';
      break;
    // multi-account FR-20: the account a new session under this project opens on.
    case 'accountId':
      next.accountId = value;
      if (accountIsRetired(accounts?.find((a) => a.id === value))) {
        delete next.modelId;
        delete next.effort;
      } else {
        delete next.runtimeModel;
      }
      break;
    // session-profiles FR-20: the profile a new session under this project opens on.
    case 'profileId':
      next.profileId = value;
      break;
  }
  return next;
}

// ---------- standards rules (FR-34.3/FR-35) ----------

/**
 * §7 case 11: the add-rule input strips newlines on paste, so a multiline rule is
 * only reachable by a non-UI caller. Also trims and caps at the contract bound —
 * the core validates again before any I/O (FR-13).
 */
export function sanitizeRuleText(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, MAX_RULE_LENGTH);
}

/** Appends a rule. An empty (or over-quota) input is a no-op. */
export function addRule(rules: string[], text: string): string[] {
  const t = sanitizeRuleText(text);
  if (t === '' || rules.length >= MAX_RULES) return rules;
  return [...rules, t];
}

/** ↑ / ↓ reorder (FR-34.3); clamped at both ends. */
export function moveRule(rules: string[], index: number, dir: -1 | 1): string[] {
  const target = index + dir;
  if (index < 0 || index >= rules.length || target < 0 || target >= rules.length) return rules;
  const next = rules.slice();
  const [row] = next.splice(index, 1);
  next.splice(target, 0, row);
  return next;
}

export function dropRule(rules: string[], index: number): string[] {
  if (index < 0 || index >= rules.length) return rules;
  return rules.filter((_, i) => i !== index);
}

/** Inline edit commit. Emptying a row leaves it untouched (delete is the × control). */
export function replaceRule(rules: string[], index: number, text: string): string[] {
  if (index < 0 || index >= rules.length) return rules;
  const t = sanitizeRuleText(text);
  if (t === '') return rules;
  const next = rules.slice();
  next[index] = t;
  return next;
}

// ---------- new-session project field (FR-22/§8 D) ----------

export interface ProjectOption {
  value: string;
  label: string;
  /** rootExists === false — rendered dim; selectable, then blocked by FR-23. */
  missing: boolean;
}

export const NO_PROJECT_LABEL = '— none —';

export function newSessionProjectOptions(projects: ProjectMeta[]): ProjectOption[] {
  return [
    { value: '', label: NO_PROJECT_LABEL, missing: false },
    ...projects.map((p) => ({ value: p.id, label: p.name, missing: !p.rootExists })),
  ];
}

// ---------- modal section errors (FR-33/FR-34/FR-36, §6c) ----------

/** The four groups of ProjectsModal that show an inline error independently. */
export type ProjectSection = 'list' | 'identity' | 'defaults' | 'standards';

/** The all-clear state for the collapsed `Record<ProjectSection, string | null>`. */
export const EMPTY_SECTION_ERRORS: Record<ProjectSection, string | null> = {
  list: null,
  identity: null,
  defaults: null,
  standards: null,
};

// ---------- IPC guard (FR-35) ----------

/**
 * FR-35: "the modal never throws". Every project command resolves a Result for
 * domain failures, but the Tauri bridge itself can still reject (no such command,
 * serialization). This funnels that into the same inline-error path.
 */
export async function safeCall<T>(p: Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await p;
  } catch (e) {
    const error: AppError = {
      code: 'INTERNAL',
      message: e instanceof Error ? e.message : String(e),
    };
    return { ok: false, error };
  }
}

// ---------- FR-27: the board's visible set (project scope AND the '/' query) ----------

/**
 * The sessions pane [1] should render, and the number its header shows.
 *
 * Extracted from Sidebar so the AND-composition is testable: the project scope is
 * applied FIRST, then the '/' name/path query, and the header count is the size of
 * the result — not of either filter alone.
 *
 * `sidebarFilter` null or '' means no query. Matching is case-insensitive over the
 * session name and its cwd, exactly as the sidebar has always done.
 */
export function visibleSessions(
  sessions: SessionMeta[],
  activeProjectId: ProjectId | null,
  sidebarFilter: string | null,
): SessionMeta[] {
  const inProject = filterSessionsInProject(sessions, activeProjectId);
  if (sidebarFilter === null || sidebarFilter === '') return inProject;
  const q = sidebarFilter.toLowerCase();
  return inProject.filter((s) => s.name.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q));
}

// ---------- FR-39: where a scope switch lands ----------

/**
 * The session a switch into `projectId` should select: the FIRST one the board
 * would list for it, or null when the project holds none (which is what makes
 * the switcher open the new-session modal instead).
 *
 * Deliberately reads the unfiltered session list rather than `visibleSessions`:
 * the sidebar's '/' query is a transient search, and landing on the first *match*
 * of a leftover query — or on nothing at all because it matches none — is not
 * what "the first session in this project" means.
 */
export function firstSessionInProject(
  sessions: SessionMeta[],
  projectId: ProjectId,
): SessionMeta | null {
  return filterSessionsInProject(sessions, projectId)[0] ?? null;
}

// ---------- FR-34: the Identity commit guard ----------

/**
 * Whether an Identity edit (name / root) may be written.
 *
 * The drafts are free-text state that lives alongside the selection, so they can
 * belong to a DIFFERENT project than the one currently selected — a list-row click
 * moves `selectedId` while a focused input still holds the previous project's text,
 * and the ensuing blur would otherwise write one project's identity onto another.
 * The modal reseeds on every selection change, but this is the load-bearing guard:
 * it refuses the write outright when the draft's owner is not the current selection,
 * so any future path that forgets to reseed fails closed rather than corrupting.
 *
 * `current` is the stored value; an edit equal to it is a no-op and not worth a
 * round-trip (a blur with no change fires on every focus traversal).
 */
export function canCommitIdentity(
  draftOwner: ProjectId | null,
  selectedId: ProjectId | null,
  draft: string,
  current: string | undefined,
): boolean {
  if (selectedId === null || current === undefined) return false;
  if (draftOwner !== selectedId) return false; // the draft belongs to another project
  return draft.trim() !== '' && draft.trim() !== current;
}
