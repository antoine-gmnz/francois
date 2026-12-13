// jira-tickets FR-8–FR-11, FR-15 (JI-3, FRAN-30): the pure half of Settings › Jira.
import { describe, expect, it } from 'vitest';
import type { JiraConnection, JiraProjectMapping, JiraStatus, JiraTicketGroup } from '../../../contract/jira-tickets';
import {
  addMapping,
  branchType,
  connectErrorField,
  connectionView,
  countFigure,
  dryRunOf,
  isProjectKey,
  mappingProblem,
  nextTicketBranch,
  PREVIEW_TICKET,
  preselectStatuses,
  renderBranch,
  renderSessionName,
  saveErrorField,
  serialSaves,
  slug,
  statusOptions,
  templateProblem,
  unmappedProjects,
} from './jira-settings';

const m = (jiraProjectKey: string, projectId: string, baseBranch?: string): JiraProjectMapping =>
  baseBranch === undefined ? { jiraProjectKey, projectId } : { jiraProjectKey, projectId, baseBranch };

describe('slug (FR-15)', () => {
  it('lowercases, collapses runs, trims and cuts at the last dash before 40', () => {
    expect(slug('OAuth state lost when the callback is retried twice', 'ORB-412')).toBe('oauth-state-lost-when-the-callback-is');
    expect(slug('  Fix: état -- perdu!! ', 'K-1')).toBe('fix-tat-perdu');
    expect(slug('snake_case_name', 'K-1')).toBe('snake-case-name');
  });

  it('cuts hard at 40 without a dash, and exactly on a dash', () => {
    expect(slug('a'.repeat(60), 'K-1')).toBe('a'.repeat(40));
    expect(slug(`${'b'.repeat(40)} tail`, 'K-1')).toBe('b'.repeat(40));
  });

  it('falls back to the key lowercased, never with an underscore', () => {
    expect(slug('ÉÉÉ !!!', 'ORB-412')).toBe('orb-412');
    expect(slug('', 'A_1-7')).toBe('a-1-7');
  });
});

describe('template rendering (FR-10)', () => {
  it('maps Bug to fix and every other type to feat', () => {
    expect(branchType('Bug')).toBe('fix');
    expect(branchType('bug')).toBe('fix');
    expect(branchType('Story')).toBe('feat');
    expect(branchType('Tâche')).toBe('feat');
  });

  it('renders the spec examples, keys with digits and underscores verbatim', () => {
    const bug = { key: 'ORB-412', type: 'Bug', summary: 'OAuth state lost when the callback is retried twice' };
    const name = renderSessionName('{slug}', bug);
    expect(name).toBe('oauth-state-lost-when-the-callback-is');
    expect(renderBranch('{type}/{key}-{slug}', bug, name)).toBe('fix/ORB-412-oauth-state-lost-when-the-callback-is');

    const story = { key: 'A_1-7', type: 'Story', summary: 'Add 2FA to the login page' };
    const storyName = renderSessionName('{slug}', story);
    expect(storyName).toBe('add-2fa-to-the-login-page');
    expect(renderBranch('{type}/{key}-{slug}', story, storyName)).toBe('feat/A_1-7-add-2fa-to-the-login-page');
  });

  it('takes the branch slug from the resolved session name, so an edited short name flows in', () => {
    expect(renderBranch('{type}/{key}-{slug}', PREVIEW_TICKET, 'oauth-state-retry')).toBe('feat/ORB-412-oauth-state-retry');
  });

  it('offers {summary} to the session name only, verbatim', () => {
    expect(renderSessionName('{key} {summary}', { key: 'A1-3', type: 'Task', summary: 'Do It' })).toBe('A1-3 Do It');
  });
});

describe('nextTicketBranch (FR-21: a second session on a ticket)', () => {
  it('appends -2, -3, … to the first session\'s branch, skipping the ones taken', () => {
    const first = 'fix/ORB-412-oauth-state-retry';
    expect(nextTicketBranch(first, [first])).toBe('fix/ORB-412-oauth-state-retry-2');
    expect(nextTicketBranch(first, [first, `${first}-2`])).toBe('fix/ORB-412-oauth-state-retry-3');
    expect(nextTicketBranch(first, [first, `${first}-3`])).toBe('fix/ORB-412-oauth-state-retry-2');
  });
});

describe('templateProblem (FR-10: unknown placeholders are refused)', () => {
  it('accepts the defaults and known placeholders', () => {
    expect(templateProblem('{type}/{key}-{slug}', 'branch')).toBeNull();
    expect(templateProblem('{slug}', 'sessionName')).toBeNull();
    expect(templateProblem('{key} {summary}', 'sessionName')).toBeNull();
  });

  it('names the unknown placeholder, the unmatched brace, and the empty template', () => {
    expect(templateProblem('{type}/{summary}', 'branch')).toBe('Unknown placeholder {summary}.');
    expect(templateProblem('{assignee}', 'sessionName')).toBe('Unknown placeholder {assignee}.');
    expect(templateProblem('{key', 'branch')).toBe('Unmatched { in the template.');
    expect(templateProblem('key}', 'branch')).toBe('Unmatched } in the template.');
    expect(templateProblem('  ', 'branch')).toBe('The template cannot be empty.');
  });
});

describe('mapping table (FR-8)', () => {
  it('validates keys against ^[A-Z][A-Z0-9_]{0,49}$', () => {
    expect(isProjectKey('ORB')).toBe(true);
    expect(isProjectKey('A_1')).toBe(true);
    expect(isProjectKey('A1')).toBe(true);
    expect(isProjectKey('1A')).toBe(false);
    expect(isProjectKey('orb')).toBe(false);
    expect(isProjectKey(`A${'B'.repeat(50)}`)).toBe(false);
  });

  it('a Jira project maps to one Francois project; a Francois project may take several', () => {
    expect(mappingProblem([m('ORB', 'p1'), m('DOC', 'p1')], ['p1'])).toBeNull();
    expect(mappingProblem([m('ORB', 'p1'), m('ORB', 'p2')], ['p1', 'p2'])).toBe(
      'ORB is already mapped — a Jira project maps to one Francois project.',
    );
  });

  it('refuses a bad key and an unknown project', () => {
    expect(mappingProblem([m('orb', 'p1')], ['p1'])).toBe('"orb" is not a Jira project key.');
    expect(mappingProblem([m('ORB', 'gone')], ['p1'])).toBe('ORB is mapped to a project that no longer exists.');
  });

  it('addMapping refuses a second mapping of the same Jira project and leaves the list alone', () => {
    const list = [m('ORB', 'p1')];
    expect(addMapping(list, m('ORB', 'p2'))).toBe(list);
    expect(addMapping(list, m('DOC', 'p1'))).toEqual([m('ORB', 'p1'), m('DOC', 'p1')]);
  });

  it('two accounts may each have a project of the same key; one account may not twice', () => {
    const of = (connectionId: string, projectId: string) => ({ ...m('ORB', projectId), connectionId });
    expect(mappingProblem([of('a', 'p1'), of('b', 'p2')], ['p1', 'p2'])).toBeNull();
    expect(mappingProblem([of('a', 'p1'), of('a', 'p2')], ['p1', 'p2'])).toContain('already mapped');
    expect(addMapping([of('a', 'p1')], of('b', 'p2'))).toHaveLength(2);
  });

  it('Map a Jira project lists the visible projects minus the mapped ones', () => {
    const all = [
      { key: 'ORB', name: 'Orbit' },
      { key: 'DOC', name: 'Docs' },
      { key: 'INF', name: 'Infra' },
    ];
    expect(unmappedProjects(all, [m('DOC', 'p1')]).map((p) => p.key)).toEqual(['ORB', 'INF']);
  });
});

const st = (name: string, category: JiraStatus['category']): JiraStatus => ({ name, category });

describe('status pickers (FR-11)', () => {
  it('preselects the only in-progress status and a status named In Review / En revue', () => {
    expect(
      preselectStatuses({ ORB: [st('To Do', 'todo'), st('In Progress', 'inProgress'), st('in review', 'inProgress')] }),
    ).toEqual({ startStatus: null, handBackStatus: 'in review' });
    expect(preselectStatuses({ FRAN: [st('À faire', 'todo'), st('En cours', 'inProgress'), st('Terminé', 'done')] })).toEqual({
      startStatus: 'En cours',
      handBackStatus: null,
    });
    expect(preselectStatuses({ A: [st('En cours', 'inProgress')], B: [st('En cours', 'inProgress'), st('En revue', 'inProgress')] })).toEqual({
      startStatus: null,
      handBackStatus: 'En revue',
    });
  });

  it('counts the same name across projects once, and leaves both empty when nothing is unambiguous', () => {
    expect(preselectStatuses({ A: [st('Doing', 'inProgress')], B: [st('Doing', 'inProgress')] }).startStatus).toBe('Doing');
    expect(preselectStatuses({})).toEqual({ startStatus: null, handBackStatus: null });
  });

  it('offers the union of names, each marked with the projects that lack it', () => {
    expect(statusOptions({ ORB: [st('In Progress', 'inProgress'), st('In Review', 'inProgress')], FRAN: [st('In Progress', 'inProgress')] })).toEqual([
      { name: 'In Progress', missingIn: [] },
      { name: 'In Review', missingIn: ['FRAN'] },
    ]);
  });
});

describe('connectionView (FR-4, FR-11b — readable, never a raw error)', () => {
  const base = { transport: 'rest' as const, checkedAt: 0 };
  const view = (c: Partial<JiraConnection>, enabled = true) => connectionView({ ...base, state: 'connected', ...c }, enabled, 120_000);
  const saved = new Date(2026, 11, 10, 12).getTime();

  it('connected: the user, site, email, token date and check age', () => {
    const v = view({ site: 'acme.atlassian.net', email: 'a@acme.io', tokenSavedAt: saved, user: { accountId: 'a', displayName: 'Antoine G.' } });
    expect(v.tone).toBe('ok');
    expect(v.title).toBe('Connected as Antoine G.');
    expect(v.detail).toBe('acme.atlassian.net · a@acme.io · token saved 2026-12-10 · checked 2 min ago');
    expect(v.hint).toBeNull();
  });

  it('checking: says so, and asks for nothing', () => {
    expect(view({ state: 'checking' })).toEqual({ tone: 'off', title: 'Checking the connection…', detail: null, hint: null });
  });

  it('signed out with no token: not connected, paste a token', () => {
    const v = view({ state: 'signed-out' });
    expect(v.title).toBe('Jira is not connected');
    expect(v.hint).toContain('API token');
  });

  it('signed out with a saved token: refused, may have expired', () => {
    const v = view({ state: 'signed-out', tokenSavedAt: saved });
    expect(v.tone).toBe('bad');
    expect(v.title).toBe('Jira refused the saved token');
    expect(v.hint).toBe('It may have expired. Paste a new one.');
  });

  it('error shows the message, never the raw detail', () => {
    const v = view({ state: 'error', error: { code: 'JIRA_UNREACHABLE', message: 'Could not reach Jira.', detail: { stderr: 'x' } } });
    expect(v.tone).toBe('bad');
    expect(v.title).toBe("Couldn't reach Jira");
    expect(v.detail).toContain('Could not reach Jira.');
    expect(v.detail).not.toContain('stderr');
  });

  it('turned off: says the token is kept', () => {
    const v = view({ site: 'acme.atlassian.net' }, false);
    expect(v.tone).toBe('off');
    expect(v.title).toBe('Jira is turned off in Francois');
    expect(v.detail).toContain('saved token are kept');
  });
});

describe('connectErrorField', () => {
  it('names the form field a refused connect points at', () => {
    expect(connectErrorField({ detail: { field: 'site' } })).toBe('site');
    expect(connectErrorField({ detail: { field: 'token' } })).toBe('token');
    expect(connectErrorField({ detail: { field: 'jql' } })).toBeNull();
    expect(connectErrorField({})).toBeNull();
  });
});

describe('saveErrorField', () => {
  const at = (code: 'INVALID_INPUT' | 'JIRA_JQL_INVALID' | 'JIRA_CONNECTION_NOT_FOUND' | 'INTERNAL', detail?: object) => saveErrorField({ code, message: 'x', detail });
  it('shows a refusal where the core says it is', () => {
    expect(at('INVALID_INPUT', { field: 'mappings', why: 'alreadyMapped', connectionId: 'a', jiraProjectKey: 'ORB' })).toBe('mappings');
    expect(at('JIRA_JQL_INVALID', { message: 'x' })).toBe('jql');
    expect(at('JIRA_JQL_INVALID', { message: 'x', connectionId: 'a', jiraProjectKey: 'ORB' })).toBe('mappings');
    expect(at('INVALID_INPUT', { field: 'criteriaSource', connectionId: 'a' })).toBe('criteriaSource');
    expect(at('INVALID_INPUT', { field: 'handBackStatus', connectionId: 'a' })).toBe('writes');
    expect(at('INVALID_INPUT', { field: 'branchTemplate' })).toBe('branchTemplate');
    expect(at('JIRA_CONNECTION_NOT_FOUND', { connectionId: 'a' })).toBe('page');
    expect(at('INTERNAL')).toBe('page');
  });
});

describe('serialSaves (edits save when a field is left — never over each other)', () => {
  type S = { a: number; b: number };
  function harness(fail = new Set<number>()) {
    let saved: S = { a: 0, b: 0 };
    const seen: S[] = [];
    const release: Array<() => void> = [];
    const run = (next: S) =>
      new Promise<S | null>((resolve) => {
        seen.push(next);
        release.push(() => {
          if (fail.has(seen.length)) return resolve(null);
          saved = next;
          resolve(next);
        });
      });
    const save = serialSaves<S>(run, () => saved);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const flush = async () => {
      for (let i = 0; i < 10; i++) {
        await tick();
        release.shift()?.();
      }
    };
    return { save, seen, flush, saved: () => saved };
  }

  it('applies each update to what the previous save stored, one at a time', async () => {
    const h = harness();
    const p1 = h.save((s) => ({ ...s, a: 1 }));
    const p2 = h.save((s) => ({ ...s, b: 2 }));
    await h.flush();
    await Promise.all([p1, p2]);
    expect(h.seen).toEqual([{ a: 1, b: 0 }, { a: 1, b: 2 }]);
    expect(h.saved()).toEqual({ a: 1, b: 2 });
  });

  it('a refused save does not poison the next one, which starts from the stored state', async () => {
    const h = harness(new Set([1]));
    const p1 = h.save((s) => ({ ...s, a: 9 }));
    const p2 = h.save((s) => ({ ...s, b: 2 }));
    await h.flush();
    expect(await p1).toBeNull();
    expect(await p2).toEqual({ a: 0, b: 2 });
  });

  it('resolves null without running when nothing is loaded yet', async () => {
    const run = (next: number) => Promise.resolve(next);
    const save = serialSaves<number>(run, () => null);
    expect(await save((n) => n + 1)).toBeNull();
  });
});

describe('countFigure (FR-9 dry run, FRAN-29 L8)', () => {
  it('never reads "50 of 50" when REST gave no total', () => {
    expect(countFigure(50, true)).toBe('50+ results');
    expect(countFigure(132, true)).toBe('50 of 132 results');
    expect(countFigure(1, false)).toBe('1 result');
    expect(countFigure(0, false)).toBe('0 results');
  });
});

describe('dryRunOf (jira-multi-account FR-34, FR-37)', () => {
  const g = (total: number, over: Partial<JiraTicketGroup> = {}): JiraTicketGroup => ({ connectionId: 'a', site: 's', jiraProjectKey: 'ORB', tickets: [], total, truncated: false, ...over });
  const refused = g(0, { error: { code: 'JIRA_JQL_INVALID', message: 'acme: no field sprint' } });
  const down = g(0, { error: { code: 'JIRA_UNREACHABLE', message: 'x' } });

  it('counts over the projects that answered, never as if the total were known', () => {
    expect(dryRunOf([g(3)])).toEqual({ kind: 'count', figure: '3 results' });
    expect(dryRunOf([g(132, { truncated: true })])).toEqual({ kind: 'count', figure: '50 of 132 results' });
    expect(dryRunOf([g(50, { truncated: true }), g(10)])).toEqual({ kind: 'count', figure: '60+ results' });
    expect(dryRunOf([g(1), g(0)])).toEqual({ kind: 'count', figure: '1 result' });
    expect(dryRunOf([g(2), refused, down])).toEqual({ kind: 'count', figure: '2 results' });
  });

  it('is refused only when no project accepted it', () => {
    expect(dryRunOf([down, refused])).toEqual({ kind: 'refused', message: 'acme: no field sprint' });
    expect(dryRunOf([down, down])).toEqual({ kind: 'error' });
  });
});
