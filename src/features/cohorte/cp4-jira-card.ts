// jira-cohorte-bridge FR-20c (JI-11, FRAN-38) — Figma 69 (`349:34495`, light L69 `349:35624`):
// the cohorte CP4 waiting card when the requester answered in Jira. Pure; WaitingCard renders it.
//
// The proposal only decides which button comes FIRST. Nothing runs on its arrival: a verdict
// button opens the existing confirmation strip, where the user types cohorte's `yes`. The note
// starts empty (spec §10.3, decision 3 — Francois never writes the developer's validation); the
// requester's comment enters it only through **Quote**, attributed and editable, for either verdict.

import type { CohortePersonDecision } from '../../../contract/cohorte-native-v4';
import type { SessionMeta } from '../../../contract/common';
import type { Cp4Proposal, Cp4State } from '../../../contract/jira-cohorte-bridge';
import { pathKey } from '../../lib/path';
import { refUid } from '../../lib/ticket-uid';

export type Cp4Verdict = Cp4Proposal['verdict'];

/** The note field's first value, whatever the proposal says. */
export const CP4_NOTE_START = '';

export interface Cp4JiraAction {
  verdict: Cp4Verdict;
  label: string;
  tier: 'primary' | 'secondary';
}

export interface Cp4JiraCard {
  label: string;
  moved: string;
  comment: { head: string; body: string; at: number } | null;
  explanation: string;
  actions: Cp4JiraAction[];
  /** **Quote <reporter>'s comment**, or null when the reporter left none. */
  quoteLabel: string | null;
}

const LABELS: Record<Cp4Verdict, string> = { ok: 'It is what she asked for', 'not-quite': 'Not quite…' };

/** `Léa M.` → `Léa` — the short form the roster, the notice and **Quote** use. */
export function firstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] || 'the requester';
}

/** FR-20b: the NEEDS YOU line of the ticket's row. */
export function cp4RosterLine(p: Cp4Proposal): string {
  const who = firstName(p.by.displayName);
  return p.verdict === 'ok' ? `CP4 · ${who} accepted in Jira — confirm` : `CP4 · ${who} reopened it in Jira`;
}

/**
 * FR-20b: the rows a held proposal puts in NEEDS YOU — every session working that ticket (the
 * host, and a plain session on it) — as roster asks carrying the proposal's line. Empty with the
 * bridge off. They win over the feature's own ask (`T-42 · CP4`): the line says why.
 */
export function cp4Asks(
  sessions: readonly Pick<SessionMeta, 'id' | 'ticket'>[],
  cp4: Readonly<Record<string, Cp4State>>,
  bridgeOn: boolean,
): Map<string, { root: string; ticket: string; line: string }> {
  const out = new Map<string, { root: string; ticket: string; line: string }>();
  if (!bridgeOn) return out;
  for (const s of sessions) {
    const p = s.ticket ? cp4[refUid(s.ticket)]?.proposal : null;
    if (p) out.set(s.id, { root: p.root, ticket: p.cohorteId, line: cp4RosterLine(p) });
  }
  return out;
}

export function cp4JiraCard(p: Cp4Proposal): Cp4JiraCard {
  const order: Cp4Verdict[] = p.verdict === 'ok' ? ['ok', 'not-quite'] : ['not-quite', 'ok'];
  const who = p.by.displayName;
  return {
    label: 'CP4 · ACCEPTANCE — FROM JIRA',
    moved: `${who} moved ${p.key} to ${p.movedTo} in Jira`,
    comment: p.comment ? { head: `${who} · on ${p.key}`, body: p.comment.body, at: p.comment.at } : null,
    explanation:
      'cohorte asks the requester whether this is what she asked for. She answered in Jira; Francois only proposes the answer — recording it is yours.',
    actions: order.map((verdict, i) => ({ verdict, label: LABELS[verdict], tier: i === 0 ? 'primary' : 'secondary' })),
    quoteLabel: p.comment ? `Quote ${firstName(who)}'s comment` : null,
  };
}

/** `"<comment>" — <reporter> in Jira (<KEY>)`, or null without a comment. */
export function quoteComment(p: Cp4Proposal): string | null {
  return p.comment ? `"${p.comment.body.trim()}" — ${p.by.displayName} in Jira (${p.key})` : null;
}

/** **Quote** fills an empty note and appends to a typed one — it never replaces the user's words. */
export function withQuote(note: string, quote: string): string {
  return note.trim() ? `${note.replace(/\s+$/, '')}\n${quote}` : quote;
}

/** The person decision a verdict button starts; `note` only when the field is not blank. */
export function acceptDecision(ticket: string, verdict: Cp4Verdict, note: string): Extract<CohortePersonDecision, { kind: 'accept' }> {
  const n = note.trim();
  return { kind: 'accept', ticket, verdict, ...(n ? { note: n } : {}) };
}

/** The strip's question for a CP4 recorded from the card: *Record CP4 as <accepted|not quite>? Type yes*. */
export function recordPrompt(d: CohortePersonDecision): string | null {
  if (d.kind !== 'accept') return null;
  return `Record CP4 as ${d.verdict === 'ok' ? 'accepted' : 'not quite'}? Type yes`;
}

/**
 * Whether a held proposal takes over the card of this kind: CP4 itself, and the kinds that would
 * otherwise show no action (`none` / `other` — cohorte 4.2's `waiting` at `acceptance` is not
 * pinned). Never a failure, a lead question or another checkpoint.
 */
export function jiraCp4Takes(kind: string, proposal: Cp4Proposal | null): proposal is Cp4Proposal {
  return proposal !== null && (kind === 'cp4' || kind === 'none' || kind === 'other');
}

/** The proposal held for one cohorte ticket of one root, if any. */
export function proposalFor(cp4: Readonly<Record<string, Cp4State>>, root: string, cohorteId: string): Cp4Proposal | null {
  const r = pathKey(root);
  for (const c of Object.values(cp4)) {
    const p = c.proposal;
    if (p && p.cohorteId === cohorteId && pathKey(p.root) === r) return p;
  }
  return null;
}
