// jira-cohorte-bridge FR-12, FR-21–FR-23 (JI-12, FRAN-39): the pure half of Settings › Jira › With cohorte.
import { describe, expect, it } from 'vitest';
import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { JiraCohorteSettings, StageGroup } from '../../../contract/jira-cohorte-bridge';
import type { JiraStatus } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import {
  cohorteSection,
  mappedRoots,
  preselectStages,
  preselectedSettings,
  saveTable,
  setCp1Plan,
  setStagePost,
  setStageStatus,
  stageOptions,
  STAGE_ROWS,
  stagePost,
  stageStatus,
} from './cohorte-settings';

const st = (name: string, category: JiraStatus['category']): JiraStatus => ({ name, category });

/** The FRAN project's real workflow: three statuses, French names, nothing for review/acceptance. */
const FRAN = { FRAN: [st('À faire', 'todo'), st('En cours', 'inProgress'), st('Terminé', 'done')] };
/** The epic's English site. */
const ORB = {
  ORB: [st('To Do', 'todo'), st('In Progress', 'inProgress'), st('In Review', 'inProgress'), st('Acceptance', 'inProgress'), st('Done', 'done'), st("Won't Do", 'done')],
};

const GROUPS: StageGroup[] = ['intake', 'backlog', 'working', 'review', 'acceptance', 'done', 'rejected'];

function defaults(): JiraCohorteSettings {
  return {
    enabled: true,
    stages: [
      { group: 'intake', status: null },
      { group: 'backlog', status: null },
      { group: 'working', status: null, post: false },
      { group: 'review', status: null, post: true },
      { group: 'acceptance', status: null, post: true },
      { group: 'done', status: null },
      { group: 'rejected', status: null, post: true },
    ],
    todoCountsAsValidated: true,
    offerCohorteFirst: true,
    cp4FromJira: true,
    tableSaved: false,
  };
}

describe('STAGE_ROWS (FR-12)', () => {
  it('lists the seven groups in order with their cohorte stages and also-posts', () => {
    expect(STAGE_ROWS.map((r) => r.group)).toEqual(GROUPS);
    expect(STAGE_ROWS[2].stages).toEqual(['framing', 'building', 'checkpoint']);
    expect(STAGE_ROWS[6].stages).toEqual(['rejected', 'abandoned']);
    expect(STAGE_ROWS.filter((r) => r.posts !== null).map((r) => r.group)).toEqual(['working', 'review', 'acceptance', 'rejected']);
  });
});

describe('preselectStages — defaults by name, then by category (FR-12)', () => {
  it('FRAN: À faire / En cours / Terminé by name; no En revue nor Recette ⇒ those rows start not mirrored', () => {
    expect(preselectStages(FRAN)).toEqual({
      intake: null,
      backlog: 'À faire',
      working: 'En cours',
      review: null,
      acceptance: null,
      done: 'Terminé',
      rejected: null,
    });
  });

  it('the English names match case-insensitively and keep the workflow casing', () => {
    expect(preselectStages(ORB)).toEqual({
      intake: null,
      backlog: 'To Do',
      working: 'In Progress',
      review: 'In Review',
      acceptance: 'Acceptance',
      done: 'Done',
      rejected: "Won't Do",
    });
    expect(preselectStages({ X: [st('in review', 'inProgress')] }).review).toBe('in review');
  });

  it('falls back to the only status of the category when the names differ', () => {
    const custom = { X: [st('Ouvert', 'todo'), st('Dev', 'inProgress'), st('Livré', 'done')] };
    expect(preselectStages(custom)).toMatchObject({ backlog: 'Ouvert', working: 'Dev', done: 'Livré' });
  });

  it('never guesses between two statuses of one category, nor for review / acceptance / rejected', () => {
    const two = { X: [st('Dev', 'inProgress'), st('QA', 'inProgress'), st('Livré', 'done'), st('Annulé', 'done')] };
    const pre = preselectStages(two);
    expect(pre.working).toBeNull();
    expect(pre.done).toBeNull();
    expect(pre.review).toBeNull();
    expect(pre.rejected).toBeNull();
    expect(pre.intake).toBeNull();
  });

  it('a row without a matching status stays not mirrored; nothing at all ⇒ all null', () => {
    expect(Object.values(preselectStages({}))).toEqual(GROUPS.map(() => null));
    expect(preselectStages({ X: [st('Backlog', 'todo')] })).toMatchObject({ backlog: 'Backlog', working: null, done: null });
  });

  it('reads the union across mapped projects', () => {
    const pre = preselectStages({ ...FRAN, ...ORB });
    expect(pre.backlog).toBe('To Do'); // English name wins over the two todo categories
    expect(pre.review).toBe('In Review');
  });
});

describe('preselectedSettings — first use only, a draft the user saves (FR-12)', () => {
  it('fills the table once as a draft — never marked saved, so the mirror cannot use it yet', () => {
    const next = preselectedSettings(defaults(), FRAN);
    expect(next?.tableSaved).toBe(false);
    expect(next && stageStatus(next, 'working')).toBe('En cours');
    expect(next && stageStatus(next, 'review')).toBeNull();
  });

  it('is saved only by the user: Save, or an edit of a row on the shown draft', () => {
    const draft = preselectedSettings(defaults(), FRAN)!;
    const saved = saveTable(draft);
    expect(saved.tableSaved).toBe(true);
    expect(stageStatus(saved, 'working')).toBe('En cours');
    const edited = setStageStatus(draft, 'review', 'En cours');
    expect(edited.tableSaved).toBe(true);
    expect(stageStatus(edited, 'working')).toBe('En cours');
  });

  it('never runs again once the table was saved — not even over an all-not-mirrored table', () => {
    expect(preselectedSettings({ ...defaults(), tableSaved: true }, FRAN)).toBeNull();
  });

  it('waits while no status is known (nothing to show yet)', () => {
    expect(preselectedSettings(defaults(), {})).toBeNull();
    expect(preselectedSettings(defaults(), { X: [] })).toBeNull();
  });
});

describe('table edits', () => {
  it('many stages may point at one status', () => {
    let s = defaults();
    for (const g of ['working', 'review', 'acceptance'] as StageGroup[]) s = setStageStatus(s, g, 'En cours');
    expect(GROUPS.filter((g) => stageStatus(s, g) === 'En cours')).toEqual(['working', 'review', 'acceptance']);
    expect(s.tableSaved).toBe(true);
  });

  it('null is not mirrored; other rows and the switches are untouched', () => {
    const s = setStageStatus(setStageStatus(defaults(), 'done', 'Done'), 'done', null);
    expect(stageStatus(s, 'done')).toBeNull();
    expect(s.cp4FromJira).toBe(true);
    expect(s.stages).toHaveLength(7);
  });

  it('also-posts switches only exist where the group posts; Post the CP1 plan is working.post', () => {
    expect(stagePost(defaults(), 'review')).toBe(true);
    expect(stagePost(defaults(), 'working')).toBe(false);
    expect(stagePost(defaults(), 'done')).toBe(false);
    const off = setStagePost(defaults(), 'review', false);
    expect(stagePost(off, 'review')).toBe(false);
    expect(setStagePost(defaults(), 'done', true)).toEqual(defaults());
    const cp1 = setCp1Plan(defaults(), true);
    expect(stagePost(cp1, 'working')).toBe(true);
    expect(cp1.tableSaved).toBe(false); // a switch is not a table choice
  });
});

describe('stageOptions (FR-21)', () => {
  it('offers the union and marks a name missing from a project as not in <KEY>', () => {
    const opts = stageOptions({ ...FRAN, ...ORB }, 'En cours');
    const enCours = opts.find((o) => o.name === 'En cours');
    expect(enCours?.label).toBe('En cours — not in ORB');
    expect(opts.find((o) => o.name === 'Done')?.label).toBe('Done — not in FRAN');
  });

  it('keeps a saved name the workflows no longer show, and works before the statuses are read', () => {
    expect(stageOptions(null, 'Recette')).toEqual([{ name: 'Recette', label: 'Recette' }]);
    expect(stageOptions(FRAN, 'Recette')[0]).toEqual({ name: 'Recette', label: 'Recette — not in FRAN' });
    expect(stageOptions(null, null)).toEqual([]);
  });
});

describe('cohorteSection — shown only when a mapped project has cohorte ≥ 4.2', () => {
  const project = (id: string, name: string, root: string) => ({ id, name, root }) as ProjectMeta;
  const projects = [project('p1', 'orbit', '/code/orbit'), project('p2', 'docs', '/code/docs')];
  const detected = (root: string, version = '4.2.0'): CohorteDetection => ({ state: 'detected', root, cli: { version, path: '/bin/cohorte' }, supportedRange: '>=4.2.0 <5.0.0' });

  it('lists the mapped project roots to detect', () => {
    expect(mappedRoots([{ jiraProjectKey: 'ORB', projectId: 'p1' }, { jiraProjectKey: 'X', projectId: 'gone' }], projects)).toEqual(['/code/orbit']);
  });

  it('is null without cohorte — the screen stays JI-3', () => {
    const mappings = [{ jiraProjectKey: 'ORB', projectId: 'p1' }];
    expect(cohorteSection(mappings, projects, {})).toBeNull();
    expect(cohorteSection(mappings, projects, { '/code/orbit': { state: 'not-detected', supportedRange: '>=4.2.0 <5.0.0' } })).toBeNull();
    expect(cohorteSection([], projects, { '/code/orbit': detected('/code/orbit') })).toBeNull();
    // An unmapped project with cohorte does not count.
    expect(cohorteSection(mappings, projects, { '/code/docs': detected('/code/docs') })).toBeNull();
  });

  it('names the detected projects and their version', () => {
    const mappings = [
      { jiraProjectKey: 'ORB', projectId: 'p1' },
      { jiraProjectKey: 'DOC', projectId: 'p2' },
    ];
    expect(cohorteSection(mappings, projects, { '/code/orbit': detected('/code/orbit', '4.2.1') })).toEqual({ projects: ['orbit'], version: '4.2.1', keys: ['ORB'] });
  });
});
