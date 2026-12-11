// The head line every roster row shares — name, badges, subagents, clock. Used by the session row (RosterRow.tsx) and the conductor card (ConductorCard.tsx).

import { GitPullRequest, GitPullRequestDraft } from 'lucide-react';
import type { SessionMeta } from '../../../contract/common';
import { useStore } from '../../lib/store';
import { ProviderMark } from '../../ui/ProviderMark';
import { Tag } from '../../ui/Tag';
import { rosterProviderMark, sessionAccountBadge } from '../accounts/accounts';
import { TicketKey } from '../jira/TicketKey';
import type { RosterRowContext } from './roster-context';
import { pullMarkerTitle } from './roster-pulls';
import './roster.css';

/**
 * On a crowded row the name gives way first, down to 56px, then the badges are clipped from the
 * right; the subagents and the clock always stay (FRAN-74).
 */
export function RowHead({
  session,
  ctx,
  keyed = false,
  clock,
  live = false,
  agents = 0,
  weight = 'strong',
}: {
  session: SessionMeta;
  ctx: RosterRowContext;
  /** jira-tickets FR-25: lead with the ticket's key and summary instead of the session name. */
  keyed?: boolean;
  clock: string;
  live?: boolean;
  agents?: number;
  weight?: 'strong' | 'normal' | 'quiet';
}): JSX.Element {
  const ticket = keyed ? session.ticket : undefined;
  return (
    <div className="roster-row__head">
      <div className="roster-row__title">
        {ticket && <TicketKey value={ticket.key} className="roster-row__key" />}
        <span className={`roster-row__name roster-row__name--${weight} truncate`} title={ticket?.summary}>
          {ticket ? ticket.summary : session.name}
        </span>
        <RowBadges session={session} ctx={ctx} />
      </div>
      <SubagentDots count={agents} />
      <span className={live ? 'roster-row__age roster-row__age--live' : 'roster-row__age'}>{clock}</span>
    </div>
  );
}

const DOTS = [1, 2, 3];

/** One dot per running subagent, three at most, then the count. The dots stay mounted so each fades in and out. */
function SubagentDots({ count }: { count: number }) {
  return (
    <span
      className={count > 0 ? 'roster-row__agents roster-row__agents--on' : 'roster-row__agents'}
      title={count > 0 ? `${count} ${count === 1 ? 'subagent' : 'subagents'} running` : undefined}
      aria-hidden={count === 0}
    >
      {DOTS.map((n) => (
        <i key={n} className={n <= count ? 'roster-row__agent roster-row__agent--on' : 'roster-row__agent'} />
      ))}
      {count > 0 && <span>{count}</span>}
    </span>
  );
}

/** PR · account · project · pane, in that order, never on a line of their own. */
function RowBadges({ session, ctx }: { session: SessionMeta; ctx: RosterRowContext }) {
  const accounts = useStore((s) => s.accounts);
  const account = sessionAccountBadge(accounts, session);
  const provider = rosterProviderMark(accounts, session, ctx.projectAccountIdOf(session));
  const pull = ctx.pulls.get(session.id) ?? null;
  // An orchestrator has no project of its own (FR-28): its scratch cwd would name a fake one.
  const project = session.orchestrator ? null : ctx.projectLabelOf(session);
  const pane = ctx.paneOf(session);
  if (!provider && !account && !project && !pane && !pull) return null;
  const PullIcon = pull?.state === 'draft' ? GitPullRequestDraft : GitPullRequest;
  return (
    <span className="roster-row__badges">
      {pull && (
        <span className="roster-row__pr" title={pullMarkerTitle(pull)} aria-label={pullMarkerTitle(pull)}>
          <PullIcon size={12} aria-hidden />
        </span>
      )}
      {provider && <ProviderMark provider={provider} size={12} />}
      {account && (
        <span className="roster-row__account truncate" title={account.title}>
          {account.text}
        </span>
      )}
      {project && (
        <Tag className="roster-row__project" title={project}>
          {project}
        </Tag>
      )}
      {pane && <span className={pane.focused ? 'roster-row__pane roster-row__pane--focused' : 'roster-row__pane'}>{pane.label}</span>}
    </span>
  );
}
