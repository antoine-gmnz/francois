// jira-cohorte-bridge FR-19 (JI-11, FRAN-38) — Figma 68 (`348:34332`, light L68 `349:35410`): the
// Ticket tab of a cohorte-linked ticket, read as cohorte's checkpoints. Pure; TicketCheckpoints.tsx
// is DOM assembly. Everything here is read from the cohorte store and the saved bridge settings —
// no Jira call, no cohorte command.
//
// The *Jira status* column is the status FR-12's table sets when the row's checkpoint is passed:
// CP0 → backlog, CP1 → working, CP3 → review, CP4 → done (frame 68 reads To Do / In Progress /
// — / In Review / Done). Autopilot has no group of its own (FR-13: rounds write nothing), so it
// reads `—`, which is not the same as a group the user set to *not mirrored*.
//
// ASSUMPTIONS (not pinned by cohorte or the spec): the row glyphs are derived from the cohorte
// ticket status (its rank in the flow), the feature's open checkpoint and its drive; CP0's
// *Validated in Jira — no CP0 here* reads the *To Do counts as validated* setting.

import type { CohorteFeatureState, CohorteTicket, CohorteTicketStatus } from '../../../contract/cohorte-native-v4';
import type { Cp4State, JiraCohorteSettings, JiraCohorteTable, StageGroup } from '../../../contract/jira-cohorte-bridge';
import type { StateKind } from '../../ui/state-kind';
import { autopilotLine } from '../cohorte/host-line';
import { cardKind, type CardKind } from '../cohorte/waiting-card';
import { stagePost, stageStatus } from './cohorte-settings';
import { firstName } from '../cohorte/cp4-jira-card';
import { otherMoveLine } from './cp4';

export type CheckpointId = 'cp0' | 'cp1' | 'autopilot' | 'cp3' | 'cp4';

export interface CheckpointRow {
  id: CheckpointId;
  title: string;
  sub: string;
  glyph: Extract<StateKind, 'done' | 'running' | 'approval' | 'pending' | 'failed'>;
  /** The mapped Jira status, `not mirrored`, or `—` (Autopilot). */
  jira: string;
  /** false only for a group the user set to *not mirrored* (shown faint). */
  mirrored: boolean;
  /** CP4 while a proposal from Jira is held: the row is violet-outlined. */
  held: boolean;
}

export interface CheckpointsInput {
  key: string;
  cohorte: { ticket: CohorteTicket; state: CohorteFeatureState | undefined; others: string[]; active: boolean };
  settings: Pick<JiraCohorteSettings, 'todoCountsAsValidated'> | null;
  /** The stage table of the ticket's own account (jira-multi-account FR-52). */
  table: JiraCohorteTable | null;
  cp4: Cp4State | undefined;
  /** The Jira ticket's own acceptance criteria (the work record's, else the detail's). */
  jiraCriteria: readonly string[];
}

export interface CheckpointsView {
  header: { key: string; cohorteId: string };
  rows: CheckpointRow[];
  mirror: string;
  criteria: { text: string; origin: string }[];
  /** `plan` — the frozen spec (`feature.plan.criteria`); `ticket` — the cohorte ticket's, while there is no plan. */
  criteriaFrom: 'plan' | 'ticket';
  otherMove: string | null;
  others: string | null;
}

const RANK: Record<CohorteTicketStatus, number> = {
  discussion: 0,
  validate: 0,
  backlog: 1,
  framing: 2,
  building: 3,
  checkpoint: 3,
  pr: 4,
  acceptance: 5,
  done: 6,
  rejected: -1,
};

const GROUP: Record<Exclude<CheckpointId, 'autopilot'>, StageGroup> = { cp0: 'backlog', cp1: 'working', cp3: 'review', cp4: 'done' };

const norm = (s: string) => s.trim().toLowerCase();

/** `<KEY>` when the criterion is one of the Jira ticket's (trimmed, case-insensitive), else `CP1`. */
export function criterionOrigin(text: string, jiraCriteria: readonly string[], key: string): string {
  const t = norm(text);
  return jiraCriteria.some((c) => norm(c) === t) ? key : 'CP1';
}

function prLabel(url: string): string {
  const n = /\/(?:pull|merge_requests)\/(\d+)/.exec(url);
  return n ? `PR #${n[1]}` : 'PR open';
}

function jiraColumn(id: CheckpointId, table: JiraCohorteTable | null): { jira: string; mirrored: boolean } {
  if (id === 'autopilot') return { jira: '—', mirrored: true };
  const status = table ? stageStatus(table, GROUP[id]) : null;
  return status ? { jira: status, mirrored: true } : { jira: 'not mirrored', mirrored: false };
}

const POSTS: [StageGroup, string][] = [
  ['working', 'the CP1 plan'],
  ['review', 'the PR link'],
  ['acceptance', 'the acceptance note'],
  ['rejected', 'why it was dropped'],
];

function mirrorLine(key: string, table: JiraCohorteTable | null, active: boolean, status: CohorteTicketStatus): string {
  if (!active) return `cohorte drove this ticket to ${status}; Francois mirrored it.`;
  const posts = table ? POSTS.filter(([g]) => stagePost(table, g)).map(([, what]) => what) : [];
  const and = posts.length === 0 ? '' : ` and posts ${posts.length === 1 ? posts[0] : `${posts.slice(0, -1).join(', ')} and ${posts[posts.length - 1]}`}`;
  return `cohorte drives this ticket; Francois mirrors it. Each time the cohorte ticket changes stage, Francois sets the Jira status in this column${and}. Francois's own Start and Hand back writes are off for ${key}.`;
}

export function checkpointsView(input: CheckpointsInput): CheckpointsView {
  const { key, cohorte, settings, table, cp4 } = input;
  const { ticket, state } = cohorte;
  const rank = RANK[ticket.status];
  const feature = state?.feature;
  const open: CardKind | null = state && state.waiting.code !== 'none' ? cardKind(state) : null;
  const failed = feature?.phase === 'failed';
  const proposal = cp4?.proposal ?? null;
  const planCount = feature?.plan?.criteria.length ?? 0;

  const row = (id: CheckpointId, title: string, glyph: CheckpointRow['glyph'], sub: string, held = false): CheckpointRow => ({
    id,
    title,
    sub,
    glyph,
    held,
    ...jiraColumn(id, table),
  });

  const cp0Glyph = open === 'cp0' ? 'approval' : rank >= 1 ? 'done' : 'pending';
  const cp0Sub =
    settings?.todoCountsAsValidated && cp0Glyph === 'done'
      ? 'Validated in Jira — no CP0 here'
      : cp0Glyph === 'approval'
        ? 'Waiting on you'
        : cp0Glyph === 'done'
          ? 'Validated'
          : 'Not validated yet';

  const cp1Glyph = open === 'cp1' ? 'approval' : rank >= 3 ? 'done' : rank === 2 ? (failed ? 'failed' : 'running') : 'pending';
  const cp1Sub =
    cp1Glyph === 'approval'
      ? 'Waiting on you — approve the plan'
      : cp1Glyph === 'done'
        ? planCount > 0
          ? `Approved · ${planCount} criteria`
          : 'Approved'
        : cp1Glyph === 'running'
          ? 'The lead is framing it'
          : 'The lead plans it with you';

  const autoGlyph =
    open === 'cp2' ? 'approval' : rank >= 4 || open === 'cp3' ? 'done' : rank === 3 && failed ? 'failed' : state?.drive?.running ? 'running' : 'pending';

  const cp3Glyph = open === 'cp3' || open === 'merge' ? 'approval' : rank >= 4 ? 'done' : 'pending';
  const cp3Sub =
    cp3Glyph === 'approval' ? 'Waiting on you — opens the PR' : cp3Glyph === 'done' ? (feature?.pr ? `Shipped · ${prLabel(feature.pr)}` : 'Shipped') : 'You · opens the PR';

  const cp4Glyph = proposal || open === 'cp4' || rank === 5 ? 'approval' : rank >= 6 ? 'done' : 'pending';
  const requester = ticket.requester.trim() || 'The requester';
  const cp4Sub = proposal
    ? `${firstName(proposal.by.displayName)} moved it to ${proposal.movedTo} in Jira — confirm`
    : cp4Glyph === 'done'
      ? 'Accepted'
      : `${requester} — from Jira or here`;

  const planned = feature?.plan?.criteria.map((c) => c.text).filter((t) => t.trim() !== '') ?? [];
  const criteriaFrom = planned.length > 0 ? 'plan' : 'ticket';
  const texts = criteriaFrom === 'plan' ? planned : ticket.criteria;

  return {
    header: { key, cohorteId: ticket.id },
    rows: [
      row('cp0', 'CP0 Ticket', cp0Glyph, cp0Sub),
      row('cp1', 'CP1 Plan', cp1Glyph, cp1Sub),
      row('autopilot', 'Autopilot', autoGlyph, feature ? autopilotLine(feature) : 'not started'),
      row('cp3', 'CP3 Ship', cp3Glyph, cp3Sub),
      row('cp4', 'CP4 Acceptance', cp4Glyph, cp4Sub, proposal !== null),
    ],
    mirror: mirrorLine(key, table, cohorte.active, ticket.status),
    criteria: texts.map((text) => ({ text, origin: criterionOrigin(text, input.jiraCriteria, key) })),
    criteriaFrom,
    otherMove: cp4?.otherMove ? otherMoveLine(cp4.otherMove) : null,
    others: cohorte.others.length > 0 ? `also filed as ${cohorte.others.join(', ')}` : null,
  };
}
