// jira-cohorte-bridge FR-19 (JI-11) — the Ticket tab of a cohorte-linked ticket, as checkpoints.
import { describe, expect, it } from 'vitest';
import type { CohorteFeatureState, CohorteStage, CohorteTicketStatus } from '../../../contract/cohorte-native-v4';
import type { JiraCohorteTable, StageGroup } from '../../../contract/jira-cohorte-bridge';
import { featureState, ticket } from '../cohorte/cohorte.testutil';
import { checkpointsView, criterionOrigin, type CheckpointsInput } from './ticket-checkpoints';

const GROUPS: StageGroup[] = ['intake', 'backlog', 'working', 'review', 'done', 'rejected'];
const settings = { todoCountsAsValidated: true };
const table = (over: Partial<Record<StageGroup, string | null>> = {}): JiraCohorteTable => ({
  connectionId: 'a',
  stages: GROUPS.map((group) => ({
    group,
    status: { intake: null, backlog: 'To Do', working: 'In Progress', review: 'In Review', done: 'Done', rejected: null, ...over }[group] ?? null,
    post: group === 'review',
  })),
  tableSaved: true,
});
const st = (stage: string, status: string): CohorteStage => ({ stage, status, model: null, costUsd: null, startedAt: null, endedAt: null, note: null });
const plan = (texts: string[]) => ({ summary: 's', criteria: texts.map((text, i) => ({ id: `c${i}`, text })), surfaces: [], risks: [], assumptions: [], questions: [], size: null });

function input(status: CohorteTicketStatus, state: CohorteFeatureState | undefined, over: Partial<CheckpointsInput> = {}): CheckpointsInput {
  return {
    key: 'ORB-412',
    cohorte: { ticket: ticket({ id: 'orb-412-oauth', status, requester: 'Léa M.', criteria: ['From the ticket'] }), state, others: [], active: status !== 'done' && status !== 'rejected' },
    settings,
    table: table(),
    jiraCriteria: [],
    ...over,
  };
}

const reviewing = featureState({}, { id: 'orb-412-oauth', ticketId: 'orb-412-oauth', phase: 'autopilot', rounds: 1, stages: [st('build', 'done'), st('review', 'running')], plan: plan(['A retried callback keeps the original state', 'state is never logged']) }, { drive: { pid: 1, log: 'l', running: true, tail: [] } });

describe('checkpointsView — rows (frame 68)', () => {
  it('five rows, each with the Jira status its group maps to; Autopilot reads —', () => {
    const v = checkpointsView(input('building', reviewing));
    expect(v.rows.map((r) => [r.id, r.title, r.jira])).toEqual([
      ['cp0', 'CP0 Ticket', 'To Do'],
      ['cp1', 'CP1 Plan', 'In Progress'],
      ['autopilot', 'Autopilot', '—'],
      ['cp3', 'CP3 Ship', 'In Review'],
      ['merged', 'Merged', 'Done'],
    ]);
    expect(v.rows.map((r) => r.glyph)).toEqual(['done', 'done', 'running', 'pending', 'pending']);
    expect(v.rows[2].sub).toBe('build ✓ · review round 1 · then fix, verify');
    expect(v.rows[1].sub).toBe('Approved · 2 criteria');
    expect(v.header).toEqual({ key: 'ORB-412', cohorteId: 'orb-412-oauth' });
  });

  it('a group set to not mirrored says so', () => {
    const v = checkpointsView(input('building', reviewing, { table: table({ review: null }) }));
    expect(v.rows.find((r) => r.id === 'cp3')?.jira).toBe('not mirrored');
    expect(v.rows.find((r) => r.id === 'cp3')?.mirrored).toBe(false);
    expect(v.rows.find((r) => r.id === 'autopilot')?.mirrored).toBe(true);
  });

  it('CP0 skipped by To Do counts as validated, else its own wording', () => {
    expect(checkpointsView(input('building', reviewing)).rows[0].sub).toBe('Validated in Jira — no CP0 here');
    const own = checkpointsView(input('validate', undefined, { settings: { todoCountsAsValidated: false } }));
    expect(own.rows[0].sub).toBe('Not validated yet');
    expect(own.rows[0].glyph).toBe('pending');
    // a cancelled CP0 strip left it in validate: the setting does not claim it was validated
    expect(checkpointsView(input('validate', undefined)).rows[0].sub).toBe('Not validated yet');
  });

  it('an open checkpoint is waiting on you (violet), and so is a merge', () => {
    const cp3 = featureState({ code: 'checkpoint', word: 'cp3' }, { phase: 'cp3', checkpoint: { kind: 'cp3', reason: null, openedAt: 'x' } });
    expect(checkpointsView(input('checkpoint', cp3)).rows.find((r) => r.id === 'cp3')?.glyph).toBe('approval');
    const merging = featureState({ code: 'person', word: 'merge' }, { phase: 'pr', pr: 'https://github.com/o/r/pull/131' });
    const v = checkpointsView(input('pr', merging));
    expect(v.rows.find((r) => r.id === 'cp3')).toMatchObject({ glyph: 'done', sub: 'Shipped · PR #131' });
    expect(v.rows.find((r) => r.id === 'merged')).toMatchObject({ glyph: 'approval', sub: 'Waiting on you — merge the PR' });
  });

  it('done: every row done', () => {
    expect(checkpointsView(input('done', featureState({}, { phase: 'done' }))).rows.every((r) => r.glyph === 'done')).toBe(true);
  });
});

describe('checkpointsView — text', () => {
  it('the mirror line names the key, and what the table posts', () => {
    expect(checkpointsView(input('building', reviewing)).mirror).toBe(
      "cohorte drives this ticket; Francois mirrors it. Each time the cohorte ticket changes stage, Francois sets the Jira status in this column and posts the PR link. Francois's own Start and Hand back writes are off for ORB-412.",
    );
    const quiet = table();
    quiet.stages = quiet.stages.map((m) => ({ ...m, post: false }));
    expect(checkpointsView(input('building', reviewing, { table: quiet })).mirror).toContain('in this column. Francois');
  });

  it('names the other filings', () => {
    const v = checkpointsView(
      input('pr', reviewing, {
        cohorte: { ticket: ticket({ id: 'orb-412-oauth', status: 'pr' }), state: reviewing, others: ['orb-412-oauth-2'], active: true },
      }),
    );
    expect(v.others).toBe('also filed as orb-412-oauth-2');
  });
});

describe('criteria (frozen spec, origin tags)', () => {
  it('tags a criterion with the key when it equals a Jira criterion (trimmed, any case), else CP1', () => {
    expect(criterionOrigin('  a retried callback keeps the ORIGINAL state ', ['A retried callback keeps the original state'], 'ORB-412')).toBe('ORB-412');
    expect(criterionOrigin('state is never logged', ['A retried callback keeps the original state'], 'ORB-412')).toBe('CP1');
  });

  it('reads the plan, falling back to the cohorte ticket while the plan has none', () => {
    const v = checkpointsView(input('building', reviewing, { jiraCriteria: ['A retried callback keeps the original state'] }));
    expect(v.criteriaFrom).toBe('plan');
    expect(v.criteria).toEqual([
      { text: 'A retried callback keeps the original state', origin: 'ORB-412' },
      { text: 'state is never logged', origin: 'CP1' },
    ]);
    const early = checkpointsView(input('framing', featureState({}, { phase: 'framing' }), { jiraCriteria: ['From the ticket'] }));
    expect(early.criteriaFrom).toBe('ticket');
    expect(early.criteria).toEqual([{ text: 'From the ticket', origin: 'ORB-412' }]);
  });
});
