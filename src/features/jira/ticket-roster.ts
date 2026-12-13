// jira-tickets FR-25 / FR-25b (JI-6, FRAN-33) — the words a ticket puts on the roster and the
// session header. Pure, so the roster's derivations are unit-tested without a DOM.

import type { SessionMeta } from '../../../contract/common';
import type { JiraConnection, JiraSettings, TicketWork } from '../../../contract/jira-tickets';

/**
 * Whether the roster shows its Jira-only furniture — the *No ticket* mention, the **Pick up a
 * ticket** footer and its palette command. False on a fresh install (settings default to
 * `enabled: true` with no mapping), turned off (FR-11b), with no mapping (nothing could be picked
 * up), and when a probe that DID run says anything but `connected`. A connection not probed yet
 * (`null`, or `checking`) counts as connected: nothing probes at app start (JI-3 note 7), and a
 * mapping only exists because the user connected once. So the roster is pixel-identical to today's until Jira
 * is actually set up.
 *
 * A session that carries `ticket` still shows its key whatever this says: the ticket is that
 * session's identity (FR-19), not a Jira surface.
 */
export function rosterTicketMode(s: { settings: JiraSettings | null; connections: readonly JiraConnection[] | null }): boolean {
  if (!s.settings?.enabled || s.settings.mappings.length === 0) return false;
  if (s.connections === null) return true;
  const state = s.connections[0]?.state;
  return state === 'connected' || state === 'checking';
}

/** `6 for you` — the scope's last list row count (§10.4); null until the picker listed that scope. */
export function pickUpCountLabel(lastListCount: number | undefined): string | null {
  return lastListCount === undefined ? null : `${lastListCount} for you`;
}

/** `n / m` over the work record's criteria; null when there are none to count. */
export function criteriaCount(work: TicketWork | undefined): { checked: number; total: number } | null {
  if (!work || work.criteria.length === 0) return null;
  return { checked: work.criteria.filter((c) => c.checked).length, total: work.criteria.length };
}

/** Whether the last hand-back transition (JI-8) succeeded. */
function handedBack(work: TicketWork | undefined): boolean {
  const last = [...(work?.lastWrites ?? [])].reverse().find((w) => w.kind === 'handBackTransition');
  return last?.outcome === 'done';
}

/**
 * FR-25: a ticket row's second line. A settled row (idle / archived) takes the first match of —
 * hand back done ⇒ `Handed back · <status after> · PR #n`; every criterion ticked ⇒
 * `<session> · n / m criteria · ready to hand back`; else `<session> · <activity>`, as any row.
 * A live row always reads `<session> · <activity>`. No activity ⇒ the session name alone.
 */
export function ticketSecondLine(input: {
  session: Pick<SessionMeta, 'name'>;
  settled: boolean;
  activity: string | null;
  work?: TicketWork;
  /** Settings' hand-back status name — the status the transition moved the ticket to. */
  handBackStatus?: string | null;
}): string {
  const { session, settled, activity, work } = input;
  if (settled && handedBack(work)) {
    const parts = ['Handed back'];
    if (input.handBackStatus) parts.push(input.handBackStatus);
    if (work?.pr) parts.push(`PR #${work.pr.number}`);
    return parts.join(' · ');
  }
  const count = criteriaCount(work);
  if (settled && count && count.checked === count.total) {
    return `${session.name} · ${count.checked} / ${count.total} criteria · ready to hand back`;
  }
  return activity ? `${session.name} · ${activity}` : session.name;
}

/** FR-25: a session without a ticket, while the roster is in ticket mode. */
export function noTicketLine(activity: string | null): string {
  return activity ? `No ticket · ${activity}` : 'No ticket';
}

/** FR-25b: the header pill's clock reads the ticket's active time once there is one (JI-8). */
export function ticketActiveMs(work: TicketWork | undefined): number | null {
  return work && work.activeMs > 0 ? work.activeMs : null;
}

/** FR-25b / Figma 65: `1 h 05` (an hour or more) or `12 min`, rounded to the minute. */
export function formatActiveMs(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}
