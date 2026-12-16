import { describe, expect, it } from 'vitest';
import type { TicketRef } from '../../../contract/common';
import type { EpicSnapshot, EpicSnapshotChild } from '../../../contract/jira-epic-cohorte';
import type { FleetStep, OrchestratorConfig, PlanStep, SpawnPlan } from '../../../contract/orchestrator';
import { draftFromPlan, dropStep, isDirty, moveStep, toEditPlanInput } from './plan-draft';
import {
  addTicketStep,
  addableTickets,
  expectedIdOf,
  isTicketPlan,
  setAfter,
  ticketChips,
  ticketHeadline,
  ticketSummary,
  ticketTitle,
} from './ticket-plan';

const SITE = 'acme.atlassian.net';
const ref = (key: string, summary = `Summary of ${key}`, type = 'Story'): TicketRef => ({
  id: key.split('-')[1]!,
  key,
  url: `https://${SITE}/browse/${key}`,
  summary,
  type,
  site: SITE,
});

const tstep = (key: string, name: string, after: number[] = [], projectId = 'p1', projectName = 'orbit'): PlanStep => ({
  name,
  task: `why ${key}`,
  projectId,
  projectName,
  modelId: '',
  modelLabel: '',
  permissionMode: 'default',
  worktree: true,
  after,
  ticket: { ref: ref(key), root: '/w/orbit' },
});

const plan = (steps: PlanStep[]): SpawnPlan => ({ requestId: 'r1', orchestratorId: 'o1', createdAt: 0, steps, argv: 'francois session spawn …' });

const child = (key: string, over: Partial<EpicSnapshotChild> = {}): EpicSnapshotChild => ({
  ref: ref(key),
  projectId: 'p1',
  root: '/w/orbit',
  blockedBy: [],
  chosen: true,
  ...over,
});

const epic = (children: EpicSnapshotChild[]): EpicSnapshot => ({ epic: ref('ORB-400'), site: SITE, children, takenAt: 1 });

const config = (e: EpicSnapshot, costBudgetUsd?: number): OrchestratorConfig => ({
  goal: 'Conduct the epic ORB-400',
  scope: ['p1'],
  limits: { maxParallel: 2, maxSessions: 32, tokenBudget: 3_000_000, ...(costBudgetUsd !== undefined && { costBudgetUsd }) },
  childDefaults: { permissionMode: 'auto', worktree: true, allowGit: false },
  askBeforeSpawning: true,
  epic: e,
});

describe('a plan of ticket steps (FR-37)', () => {
  it('is told apart from a plan of sessions', () => {
    expect(isTicketPlan([tstep('ORB-1', 'a')])).toBe(true);
    expect(isTicketPlan([{ ...tstep('ORB-1', 'a'), ticket: undefined }])).toBe(false);
    expect(isTicketPlan([])).toBe(false);
  });

  it('asks in the brief’s words', () => {
    expect(ticketTitle(5)).toBe('Take 5 tickets in this order?');
    expect(ticketTitle(1)).toBe('Take 1 ticket in this order?');
    expect(ticketHeadline([tstep('ORB-1', 'a'), tstep('ORB-2', 'b')])).toBe('2 tickets · orbit · draft');
    expect(ticketHeadline([tstep('ORB-1', 'a'), tstep('ORB-2', 'b', [], 'p2', 'docs')])).toBe('2 tickets · 2 projects · draft');
  });

  it('says who starts and who waits for a merge, bounded by the slots', () => {
    const steps = [tstep('ORB-1', 'a'), tstep('ORB-2', 'b', [1]), tstep('ORB-3', 'c', [1]), tstep('ORB-4', 'd', [1]), tstep('ORB-5', 'e', [2])];
    expect(ticketSummary(steps, 2)).toBe('1 starts now, 4 wait for a merge. Each ticket still asks you for its plan, its PR and its merge.');
    expect(ticketSummary([tstep('ORB-1', 'a'), tstep('ORB-2', 'b'), tstep('ORB-3', 'c')], 2)).toBe(
      '2 start now, 1 waits for a free slot. Each ticket still asks you for its plan, its PR and its merge.',
    );
  });

  it('chips: Runs on · Parallel · Cost limit, no Base', () => {
    const c = config(epic([child('ORB-1')]));
    expect(ticketChips(c, undefined, '4.3.0')).toEqual([
      { label: 'Runs on', value: 'cohorte 4.3' },
      { label: 'Parallel', value: '2' },
      { label: 'Cost limit', value: 'off' },
    ]);
    expect(ticketChips(config(epic([]), 40), { active: 0, maxParallel: 3, sessions: 0, maxSessions: 32, tokensUsed: 0, tokensPartial: false, tokenBudget: 1, costUsd: 0, costBudgetUsd: 40 }, null)).toEqual([
      { label: 'Parallel', value: '3' },
      { label: 'Cost limit', value: '$40' },
    ]);
  });

  it('the expected cohorte id follows the step’s name', () => {
    expect(expectedIdOf(tstep('ORB-405', 'backoff-cap'))).toBe('orb-405-backoff-cap');
    expect(expectedIdOf({ ...tstep('ORB-1', 'a'), ticket: undefined })).toBeNull();
  });
});

describe('Edit order keeps every after valid (FR-37)', () => {
  const three = () => draftFromPlan(plan([tstep('ORB-1', 'a'), tstep('ORB-2', 'b', [1]), tstep('ORB-3', 'c', [1, 2])]));

  it('setAfter keeps earlier steps only, once each, in order', () => {
    const d = setAfter(three(), 2, [3, 2, 2, 1, 7, 0]);
    expect(d.steps[2]!.after).toEqual([1, 2]);
    expect(setAfter(three(), 0, [1, 2]).steps[0]!.after).toEqual([]);
    expect(setAfter(three(), 9, [1])).toEqual(three());
  });

  it('a move or a drop never leaves an after pointing forward or at nothing', () => {
    const moved = moveStep(three(), 2, 0);
    moved.steps.forEach((s, i) => s.after.forEach((a) => expect(a).toBeLessThan(i + 1)));
    const dropped = dropStep(three(), 0);
    expect(dropped.steps.map((s) => s.after)).toEqual([[], [1]]);
  });

  it('Save sends the ticket and nothing cohorte owns', () => {
    const d = setAfter(three(), 2, [2]);
    const wire = toEditPlanInput(d).steps[2]!;
    expect(wire).toEqual({
      name: 'c',
      task: 'why ORB-3',
      projectId: 'p1',
      modelId: '',
      permissionMode: 'default',
      worktree: true,
      after: [2],
      ticket: { ref: ref('ORB-3'), root: '/w/orbit' },
    });
    expect(isDirty(d, plan([tstep('ORB-1', 'a'), tstep('ORB-2', 'b', [1]), tstep('ORB-3', 'c', [1, 2])]))).toBe(true);
    expect(isDirty(three(), plan([tstep('ORB-1', 'a'), tstep('ORB-2', 'b', [1]), tstep('ORB-3', 'c', [1, 2])]))).toBe(false);
  });
});

describe('+ Add a ticket from the epic, and only from it (FR-37)', () => {
  const snapshot = epic([
    child('ORB-1'),
    child('ORB-2', { chosen: false }),
    child('ORB-3', { excluded: 'done' }),
    child('ORB-4', { leftEpic: true }),
    child('ORB-5', { excluded: 'noCohorte', root: undefined }),
    child('ORB-6', { projectId: undefined, excluded: 'projectNotMapped' }),
    child('ORB-7'),
  ]);
  const fleetStep = (key: string, state: FleetStep['state']): FleetStep => ({ key: `r0:1`, requestId: 'r0', index: 1, step: tstep(key, 'x'), state, afterKeys: [] });

  it('offers the takeable tickets not in the plan nor held by the fleet, chosen or not', () => {
    const d = draftFromPlan(plan([tstep('ORB-1', 'a')]));
    expect(addableTickets(snapshot, d.steps, [fleetStep('ORB-7', 'active')]).map((c) => c.ref.key)).toEqual(['ORB-2']);
    expect(addableTickets(snapshot, d.steps, [fleetStep('ORB-7', 'dropped')]).map((c) => c.ref.key)).toEqual(['ORB-2', 'ORB-7']);
    expect(addableTickets(undefined, d.steps, [])).toEqual([]);
  });

  it('adds it last with no after, a valid short name and its project', () => {
    const d = draftFromPlan(plan([tstep('ORB-1', 'a')]));
    const c = child('ORB-2', { chosen: false, ref: ref('ORB-2', 'Honour config.retry.maxAttempts in the Worker — fast!') });
    const out = addTicketStep(d, c, [{ id: 'p1', name: 'orbit' }]);
    const added = out.steps[1]!;
    expect(added.ticket).toEqual({ ref: c.ref, root: '/w/orbit' });
    expect(added.after).toEqual([]);
    expect(added.projectName).toBe('orbit');
    expect(added.name).toMatch(/^[a-z0-9][a-z0-9._-]{0,47}$/);
    expect(added.name.length).toBeLessThanOrEqual(32);
    expect(added.task).toBe('Added by you in Edit order.');
    expect(added.key).not.toBe(d.steps[0]!.key);
  });

  it('never gives two steps the same name', () => {
    const d = draftFromPlan(plan([tstep('ORB-1', 'same')]));
    const out = addTicketStep(d, child('ORB-2', { ref: ref('ORB-2', 'Same') }), []);
    expect(out.steps[1]!.name).toBe('same-2');
  });

  it('a child with no project or root is not added', () => {
    const d = draftFromPlan(plan([tstep('ORB-1', 'a')]));
    expect(addTicketStep(d, child('ORB-5', { root: undefined }), [])).toBe(d);
  });
});
