// jira-cohorte-bridge FR-20 / FR-20b (JI-11, FRAN-38) — what a CP4 proposal from Jira says in
// the roster and the desktop notice, and when that notice fires. Pure: cp4-feed.ts wires it.
//
// A proposal is only ever a proposal: nothing here (or anywhere) runs a cohorte command on its
// arrival — recording CP4 is the user's typed `yes` in the CP4 card's strip (FR-20c).

import type { Cp4OtherMove, Cp4Proposal, Cp4State } from '../../../contract/jira-cohorte-bridge';
import type { JiraEvent } from '../../../contract/jira-tickets';
import { identityUid } from '../../lib/ticket-uid';
import { firstName } from '../cohorte/cp4-jira-card';

/** FR-20: a move by anyone else yields no proposal, only this note. */
export function otherMoveLine(m: Cp4OtherMove): string {
  return `moved to ${m.movedTo} by ${m.by.displayName} — not the requester`;
}

/** One move = one notice: the ticket, the moment of the move, the verdict it proposes. */
export function cp4NoticeKey(p: Cp4Proposal): string {
  return `${identityUid(p)}\u0000${p.at}\u0000${p.verdict}`;
}

export interface Cp4Notice {
  body: string;
  /** The ticket's `ticketUid`. */
  uid: string;
}

/**
 * FR-20b — whether this `cp4.proposal` earns a desktop notice. Only a NEW move does: a later
 * comment on a held proposal (same key), a withdrawal, a move already held before this window
 * subscribed (the initial fetch put it in `prev`) and a move seen earlier in this run never do.
 * `seen` keeps its keys across withdrawals (memory only), so a re-derived move stays silent.
 */
export function cp4NoticeFor(e: Extract<JiraEvent, { type: 'cp4.proposal' }>, prev: Cp4State | undefined, seen: Set<string>): Cp4Notice | null {
  if (prev?.proposal) seen.add(cp4NoticeKey(prev.proposal));
  const p = e.proposal;
  if (!p) return null;
  const key = cp4NoticeKey(p);
  if (seen.has(key)) return null;
  seen.add(key);
  const who = firstName(p.by.displayName);
  const body = p.verdict === 'ok' ? `CP4 · ${who} accepted ${p.key} in Jira — confirm` : `CP4 · ${who} reopened ${p.key} in Jira`;
  return { body, uid: identityUid(p) };
}
