// overview — presentation helpers local to the OVERVIEW dashboard. Everything
// aggregational lives in contract/overview.ts; what is here is purely how the
// aggregate is WORDED. Both files are unit-tested in overview.test.ts.

import type { ProjectId, SessionMeta } from '../../../contract/common';
import { countByStatus, type FleetTotals, type OverviewGroup } from '../../../contract/overview';
import { sessionInProject } from '../../lib/session-scope';

/**
 * A monotonically increasing id for an activity entry. `Date.now()` alone is not
 * enough — several events routinely land in the same millisecond and React would
 * see duplicate keys — so a process-local counter is appended.
 */
let activitySeq = 0;
export function mintActivityId(at: number): string {
  activitySeq += 1;
  return `${at}-${activitySeq}`;
}

/** One segment of the totals strip. `tone` selects the token at render. */
export interface TotalsSegment {
  label: string;
  value: number;
  tone: 'active' | 'blocked' | 'ready' | 'done' | 'error' | 'neutral' | 'accent';
}

/**
 * The totals strip, ZERO-VALUED SEGMENTS REMOVED — a dashboard that always reads
 * "0 error" trains the eye to ignore the word, which is exactly the word that must
 * still register at a glance when it is not zero.
 *
 * `starting` folds into "active": the distinction matters on a single card, where
 * you are watching one turn come up, but a fleet total of "1 starting" is noise.
 * The two parked states fold into ONE "waiting" segment for the same reason —
 * the totals strip answers "how many want me?", and the needs-attention list
 * right below it is where the approval/question split is actionable.
 */
export function totalsSegments(t: FleetTotals): TotalsSegment[] {
  const all: TotalsSegment[] = [
    { label: 'active', value: t.counts.running + t.counts.starting, tone: 'active' },
    { label: 'waiting', value: t.counts.awaiting_approval + t.counts.awaiting_input, tone: 'blocked' },
    { label: 'ready', value: t.counts.idle, tone: 'ready' },
    { label: 'done', value: t.counts.done, tone: 'done' },
    { label: 'error', value: t.counts.error, tone: 'error' },
    { label: 'files', value: t.changedFiles, tone: 'neutral' },
    { label: 'agents', value: t.runningAgents, tone: 'accent' },
  ];
  return all.filter((s) => s.value > 0);
}

/**
 * A group header's second line: the session count, then only the statuses worth
 * calling out. `idle` is the resting state — naming it adds nothing, so a group
 * where everything is merely ready reads as just its count.
 */
export function formatGroupSubtitle(g: OverviewGroup): string {
  const n = g.sessions.length;
  if (n === 0) return 'no sessions';
  const parts = [`${n} session${n === 1 ? '' : 's'}`];
  const active = g.counts.running + g.counts.starting;
  const waiting = g.counts.awaiting_approval + g.counts.awaiting_input;
  if (active > 0) parts.push(`${active} active`);
  // Before error: a group with something parked has work you can unblock now,
  // and the subtitle truncates from the right on a narrow pane.
  if (waiting > 0) parts.push(`${waiting} waiting`);
  if (g.counts.error > 0) parts.push(`${g.counts.error} error`);
  if (g.counts.done > 0) parts.push(`${g.counts.done} done`);
  return parts.join(' · ');
}

/**
 * orchestrator FR-28: `groupSessionsByProject` buckets by `projectId`, and an orchestrator has
 * none — so scoped to a project it vanishes. Add the orchestrators whose marker scope names the
 * active project to that project's group. All projects (null) is untouched: they already sit in
 * the unlinked bucket there.
 */
export function withScopedOrchestrators(
  groups: readonly OverviewGroup[],
  sessions: readonly SessionMeta[],
  activeProjectId: ProjectId | null,
): OverviewGroup[] {
  if (activeProjectId === null) return groups.slice();
  const extra = sessions.filter((s) => s.orchestrator && sessionInProject(s, activeProjectId));
  if (extra.length === 0) return groups.slice();
  return groups.map((g) => {
    if (g.projectId !== activeProjectId) return g;
    const own = [...g.sessions, ...extra].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return { ...g, sessions: own, counts: countByStatus(own) };
  });
}
