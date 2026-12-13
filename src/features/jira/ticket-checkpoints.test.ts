// jira-cohorte-bridge FR-19 (JI-11) — the Ticket tab of a cohorte-linked ticket, as checkpoints.
import { describe, expect, it } from 'vitest';
import type { CohorteFeatureState, CohorteStage, CohorteTicketStatus } from '../../../contract/cohorte-native-v4';
import type { Cp4Proposal, JiraCohorteSettings, StageGroup } from '../../../contract/jira-cohorte-bridge';
import { featureState, ticket } from '../cohorte/cohorte.testutil';
import { checkpointsView, criterionOrigin, type CheckpointsInput } from './ticket-checkpoints';

const GROUPS: StageGroup[] = ['intake', 'backlog', 'working', 'review', 'acceptance', 'done', 'rejected'];
const settings = (over: Partial<Record<StageGroup, string | null>> = {}, rest: Partial<JiraCohorteSettings> = {}): JiraCohorteSettings => ({
  enabled: true,
  stages: GROUPS.map((group) => ({
    group,
    status: { intake: null, backlog: 'To Do', working: 'In Progress', review: 'In Review', acceptance: 'Acceptance', done: 'Done', rejected: null, ...over }[group] ?? null,
    post: group === 'review' || group === 'acceptance',
  })),
  todoCountsAsValidated: true,
  offerCohorteFirst: true,
  cp4FromJira: true,
  tableSaved: true,
  ...rest,
});
const st = (stage: string, status: string): CohorteStage => ({ stage, status, model: null, costUsd: null, startedAt: null, endedAt: null, note: null });
const plan = (texts: string[]) => ({ summary: 's', criteria: texts.map((text, i) => ({ id: `c${i}`, text })), surfaces: [], risks: [], assumptions: [], questions: [], size: null });

function input(status: CohorteTicketStatus, state: CohorteFeatureState | undefined, over: Partial<CheckpointsInput> = {}): CheckpointsInput {
  return {
    key: 'ORB-412',
    cohorte: { ticket: ticket({ id: 'orb-412-oauth', status, requester: 'Léa M.', criteria: ['From the ticket'] }), state, others: [], active: status !== 'done' && status !== 'rejected' },
    settings: settings(),
    cp4: undefined,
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
      ['cp4', 'CP4 Acceptance', 'Done'],
    ]);
    expect(v.rows.map((r) => r.glyph)).toEqual(['done', 'done', 'running', 'pending', 'pending']);
    expect(v.rows[2].sub).toBe('build ✓ · review round 1 · then fix, verify');
    expect(v.rows[1].sub).toBe('Approved · 2 criteria');
    expect(v.header).toEqual({ key: 'ORB-412', cohorteId: 'orb-412-oauth' });
  });

  it('a group set to not mirrored says so', () => {
    const v = checkpointsView(input('building', reviewing, { settings: settings({ review: null }) }));
    expect(v.rows.find((r) => r.id === 'cp3')?.jira).toBe('not mirrored');
    expect(v.rows.find((r) => r.id === 'cp3')?.mirrored).toBe(false);
    expect(v.rows.find((r) => r.id === 'autopilot')?.mirrored).toBe(true);
  });

  it('CP0 skipped by To Do counts as validated, else its own wording', () => {
    expect(checkpointsView(input('building', reviewing)).rows[0].sub).toBe('Validated in Jira — no CP0 here');
    const own = checkpointsView(input('validate', undefined, { settings: settings({}, { todoCountsAsValidated: false }) }));
    expect(own.rows[0].sub).toBe('Not validated yet');
    expect(own.rows[0].glyph).toBe('pending');
    // a cancelled CP0 strip left it in validate: the setting does not claim it was validated
    expect(checkpointsView(input('validate', undefined)).rows[0].sub).toBe('Not validated yet');
  });

  it('an open checkpoint is waiting on you (violet); a held CP4 proposal outlines the row', () => {
    const cp3 = featureState({ code: 'checkpoint', word: 'cp3' }, { phase: 'checkpoint', checkpoint: { kind: 'cp3', reason: null, openedAt: 'x' } });
    expect(checkpointsView(input('checkpoint', cp3)).rows.find((r) => r.id === 'cp3')?.glyph).toBe('approval');
    const proposal: Cp4Proposal = { site: 'acme.atlassian.net', ticketId: '1', key: 'ORB-412', cohorteId: 'orb-412-oauth', root: '/r', verdict: 'ok', movedTo: 'Done', by: { accountId: 'a', displayName: 'Léa M.' }, at: 1 };
    const accept = featureState({ code: 'person', word: 'accept' }, { phase: 'closing', pr: 'https://github.com/o/r/pull/131' });
    const v = checkpointsView(input('acceptance', accept, { cp4: { site: 'acme.atlassian.net', ticketId: '1', key: 'ORB-412', proposal } }));
    const cp4 = v.rows.find((r) => r.id === 'cp4');
    expect(cp4).toMatchObject({ glyph: 'approval', held: true, sub: 'Léa moved it to Done in Jira — confirm' });
    expect(v.rows.find((r) => r.id === 'cp3')?.sub).toBe('Shipped · PR #131');
    expect(checkpointsView(input('acceptance', accept)).rows.find((r) => r.id === 'cp4')).toMatchObject({ held: false, sub: 'Léa M. — from Jira or here' });
  });

  it('done: every row done', () => {
    expect(checkpointsView(input('done', featureState({}, { phase: 'done' }))).rows.every((r) => r.glyph === 'done')).toBe(true);
  });
});

describe('checkpointsView — text', () => {
  it('the mirror line names the key, and what the table posts', () => {
    expect(checkpointsView(input('building', reviewing)).mirror).toBe(
      "cohorte drives this ticket; Francois mirrors it. Each time the cohorte ticket changes stage, Francois sets the Jira status in this column and posts the PR link and the acceptance note. Francois's own Start and Hand back writes are off for ORB-412.",
    );
    const quiet = settings({}, {});
    quiet.stages = quiet.stages.map((m) => ({ ...m, post: false }));
    expect(checkpointsView(input('building', reviewing, { settings: quiet })).mirror).toContain('in this column. Francois');
  });

  it('notes a move by someone else, and the other filings', () => {
    const v = checkpointsView(
      input('acceptance', reviewing, {
        cp4: { site: 'acme.atlassian.net', ticketId: '1', key: 'ORB-412', proposal: null, otherMove: { movedTo: 'Done', by: { accountId: 'b', displayName: 'Sam K.' }, at: 1 } },
        cohorte: { ticket: ticket({ id: 'orb-412-oauth', status: 'acceptance' }), state: reviewing, others: ['orb-412-oauth-2'], active: true },
      }),
    );
    expect(v.otherMove).toBe('moved to Done by Sam K. — not the requester');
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
