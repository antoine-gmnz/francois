import { describe, expect, it } from 'vitest';
import type { AppError, Result } from '../../../contract/common';
import type { EpicChild, JiraEpicDetail, JiraEpicSummary, JiraEpicsData } from '../../../contract/jira-epic-cohorte';
import type { FleetStep } from '../../../contract/orchestrator';
import {
  MAX_EPIC_TICKETS,
  canPlanEpic,
  costLimitProblem,
  choose,
  conductedSummary,
  epicCount,
  epicList,
  epicsTabShown,
  exclusionText,
  filedText,
  groupsAnswered,
  groupsAsked,
  initialChoice,
  overLimit,
  planFooter,
  startInputOf,
  takeCount,
  conductorName,
} from './epic-picker';

const SITE = 'acme.atlassian.net';
const ref = (key: string, summary = `About ${key}`) => ({ id: key.split('-')[1]!, key, url: `https://${SITE}/browse/${key}`, summary, type: 'Story', site: SITE });
const todo = { name: 'To Do', category: 'todo' as const };
const done = { name: 'Done', category: 'done' as const };
const epic = (key: string, projectId = 'p1'): JiraEpicSummary => ({ ref: { ...ref(key), type: 'Epic' }, status: todo, projectId });
const child = (key: string, over: Partial<EpicChild> = {}): EpicChild => ({ ref: ref(key), status: todo, projectId: 'p1', root: '/w/orbit', blockedBy: [], ...over });
const detail = (children: EpicChild[], over: Partial<JiraEpicDetail> = {}): JiraEpicDetail => ({
  ref: { ...ref('ORB-400', 'OAuth retries are safe end to end'), type: 'Epic' },
  connectionId: 'a',
  status: todo,
  goal: 'A slow provider must never log anyone out.',
  children,
  truncated: false,
  ...over,
});

describe('the Epics tab shows only with cohorte (FR-34)', () => {
  const detected = { state: 'detected' as const, root: '/w/orbit', supportedRange: '>=4.2.0 <5.0.0' as const };
  it('needs a mapped project whose root cohorte detected, with the bridge on', () => {
    expect(epicsTabShown(['/w/orbit'], { '/w/orbit': detected }, true)).toBe(true);
    expect(epicsTabShown(['/w/orbit'], { '/w/orbit': detected }, false)).toBe(false);
    expect(epicsTabShown(['/w/orbit'], {}, true)).toBe(false);
    expect(epicsTabShown(['/w/orbit'], { '/w/orbit': { ...detected, state: 'not-detected' } }, true)).toBe(false);
    expect(epicsTabShown([], { '/w/orbit': detected }, true)).toBe(false);
  });
});

describe('one section per account, each with its own answer (FR-34, MA FR-41/42)', () => {
  const ok = (groups: JiraEpicsData['groups']): Result<JiraEpicsData> => ({ ok: true, data: { groups } });
  const group = (connectionId: string, epics: JiraEpicSummary[], error?: AppError) => ({ connectionId, site: SITE, epics, truncated: false, ...(error && { error }) });

  it('fills the groups that wait for that answer, and no other', () => {
    let s = groupsAsked({}, ['a', 'b'], 1);
    s = groupsAsked(s, ['b'], 2);
    s = groupsAnswered(s, ['a', 'b'], 1, ok([group('a', [epic('ORB-1')]), group('b', [epic('INF-1')])]));
    expect(s.a?.data).toEqual({ phase: 'ok', group: group('a', [epic('ORB-1')]) });
    expect(s.b?.data).toEqual({ phase: 'loading' });
  });

  it('a group’s error is its own; a superseded one is ignored', () => {
    let s = groupsAsked({}, ['a', 'b'], 1);
    const superseded: AppError = { code: 'INTERNAL', message: 'superseded', detail: { superseded: true } };
    s = groupsAnswered(s, ['a', 'b'], 1, ok([group('a', [], { code: 'JIRA_UNREACHABLE', message: 'down' }), group('b', [], superseded)]));
    expect(s.a?.data).toEqual({ phase: 'error', error: { code: 'JIRA_UNREACHABLE', message: 'down' } });
    expect(s.b?.data).toEqual({ phase: 'loading' });
    const whole = groupsAnswered(groupsAsked({}, ['a'], 3), ['a'], 3, { ok: false, error: superseded });
    expect(whole.a?.data).toEqual({ phase: 'loading' });
  });

  it('lists across sections, filtered by key or words, rows told apart by uid', () => {
    let s = groupsAsked({}, ['a', 'b'], 1);
    s = groupsAnswered(s, ['a', 'b'], 1, ok([group('a', [epic('ORB-1'), epic('ORB-2')]), group('b', [epic('ORB-1')])]));
    const accounts = [
      { id: 'a', label: 'acme', site: SITE },
      { id: 'b', label: 'client-b', site: 'b.atlassian.net' },
    ];
    const list = epicList(accounts, s, '');
    expect(list.sections.map((x) => [x.account.id, x.epics.length, x.start])).toEqual([
      ['a', 2, 0],
      ['b', 1, 2],
    ]);
    expect(list.rows).toHaveLength(3);
    expect(epicList(accounts, s, 'orb-2').rows.map((e) => e.ref.key)).toEqual(['ORB-2']);
    expect(epicList(accounts, s, 'nothing').noMatch).toBe(true);
    expect(epicCount(s)).toBe(3);
    expect(epicCount(groupsAsked({}, ['a'], 1))).toBeNull();
  });
});

describe('the detail: which tickets it takes (FR-35)', () => {
  it('ticks the takeable ones, a filed one included, never an excluded one', () => {
    const d = detail([child('ORB-1'), child('ORB-2', { filed: { cohorteId: 'orb-2-x', stage: 'review' } }), child('ORB-3', { excluded: 'done', status: done })]);
    const chosen = initialChoice(d.children);
    expect([...chosen]).toEqual(['ORB-1', 'ORB-2']);
    expect(takeCount(chosen, d.children)).toBe('2 of 3');
    expect(choose(chosen, d.children[2]!, d.children)).toBe(chosen);
    expect([...choose(chosen, d.children[0]!, d.children)]).toEqual(['ORB-2']);
  });

  it('more than 32: the first 32 by rank, the others over the limit until one is free', () => {
    const many = Array.from({ length: 41 }, (_, i) => child(`INF-${i + 1}`));
    const chosen = initialChoice(many);
    expect(chosen.size).toBe(MAX_EPIC_TICKETS);
    expect(chosen.has('INF-33')).toBe(false);
    expect(overLimit(chosen, many[32]!)).toBe(true);
    expect(choose(chosen, many[32]!, many)).toBe(chosen);
    const freed = choose(chosen, many[0]!, many);
    expect(overLimit(freed, many[32]!)).toBe(false);
    expect(choose(freed, many[32]!, many).has('INF-33')).toBe(true);
  });

  it('says why a ticket is left out, in the brief’s words', () => {
    const name = (id: string) => (id === 'p2' ? 'docs' : null);
    expect(exclusionText(child('ORB-1', { excluded: 'done', status: done }), name)).toBe('already done in Jira');
    expect(exclusionText(child('ORB-1', { excluded: 'done' }), name)).toBe('already delivered by cohorte');
    expect(exclusionText(child('OPS-7', { excluded: 'projectNotMapped', projectId: undefined }), name)).toBe('OPS is not mapped to a project');
    expect(exclusionText(child('DOC-77', { excluded: 'noCohorte', projectId: 'p2' }), name)).toBe('docs has no cohorte');
    expect(exclusionText(child('ORB-9', { excluded: 'ambiguous' }), name)).toBe('ORB is mapped from two Jira sites in this project');
    expect(exclusionText(child('ORB-9', { excluded: 'cohorteReading' }), name)).toBe('reading cohorte’s tickets…');
    expect(exclusionText(child('ORB-9', { excluded: 'keyTooLong' }), name)).toBe('its key is too long for cohorte');
    expect(exclusionText(child('ORB-9'), name)).toBeNull();
  });

  it('a filed ticket says where it is in cohorte', () => {
    expect(filedText(child('ORB-2', { filed: { cohorteId: 'orb-2-x', stage: 'cp2' } }))).toBe('in cohorte · cp2');
    expect(filedText(child('ORB-2'))).toBeNull();
  });

  it('the footer says what leaves the machine, and that nothing starts before approval (FR-36)', () => {
    expect(planFooter(5, 7, 5)).toBe('Sends the text of these 5 tickets to the orchestrator. Nothing starts before you approve the order.');
    expect(planFooter(1, 7, 5)).toBe('Sends the text of this ticket to the orchestrator. Nothing starts before you approve the order.');
    expect(planFooter(0, 5, 0)).toBe('Nothing to plan: none of these 5 tickets can be taken.');
    expect(planFooter(0, 5, 3)).toBe('Tick a ticket to plan. Nothing starts before you approve the order.');
  });

  it('the launch sends the chosen tickets in Jira’s order, and the limits', () => {
    const d = detail([child('ORB-1'), child('ORB-2'), child('ORB-3')]);
    const chosen = new Set(['ORB-3', 'ORB-1']);
    expect(startInputOf(d, chosen, { maxParallel: 2 })).toEqual({ key: 'ORB-400', site: SITE, tickets: ['ORB-1', 'ORB-3'], name: 'oauth-retries-are-safe-end-to-end', maxParallel: 2 });
    expect(startInputOf(d, chosen, { maxParallel: 3, costBudgetUsd: 40, modelId: 'm' })).toMatchObject({ maxParallel: 3, costBudgetUsd: 40, modelId: 'm' });
    expect(conductorName(detail([], { ref: { ...ref('ORB-400', '!!!'), type: 'Epic' } }))).toBe('orb-400');
  });
});

describe('Plan <KEY> (FR-35)', () => {
  it('is disabled with no ticket, with only excluded ones, past a bad cost limit, or once conducted', () => {
    const d = detail([child('ORB-1'), child('ORB-2', { excluded: 'done', status: done })]);
    expect(canPlanEpic(d, new Set(['ORB-1']), null)).toBe(true);
    expect(canPlanEpic(d, new Set(), null)).toBe(false);
    expect(canPlanEpic(d, new Set(['ORB-2']), null)).toBe(false);
    expect(canPlanEpic(null, new Set(['ORB-1']), null)).toBe(false);
    expect(canPlanEpic({ ...d, conductedBy: 'o1' }, new Set(['ORB-1']), null)).toBe(false);
    expect(canPlanEpic(d, new Set(['ORB-1']), costLimitProblem('0'))).toBe(false);
  });

  it('a cost limit is off when empty, and between $0 and $10,000 otherwise', () => {
    expect(costLimitProblem('')).toBeNull();
    expect(costLimitProblem('40')).toBeNull();
    expect(costLimitProblem('0')).not.toBeNull();
    expect(costLimitProblem('10001')).not.toBeNull();
    expect(costLimitProblem('.')).not.toBeNull();
  });
});

describe('an epic already conducted (72c)', () => {
  const fstep = (key: string, state: FleetStep['state']): FleetStep => ({
    key: `r:${key}`,
    requestId: 'r',
    index: 1,
    step: { name: key, task: '', projectId: 'p1', projectName: 'orbit', modelId: '', modelLabel: '', permissionMode: 'default', worktree: true, after: [], ticket: { ref: ref(key), root: '/w' } },
    state,
    afterKeys: [],
  });
  it('counts what is merged over the tickets it planned', () => {
    expect(conductedSummary([fstep('ORB-1', 'done'), fstep('ORB-2', 'active'), fstep('ORB-3', 'dropped')])).toEqual({ merged: 1, planned: 2, line: '1 of 2 merged' });
    expect(conductedSummary([])).toEqual({ merged: 0, planned: 0, line: null });
  });
});
