// The roster's state-grouped body — design 12b's "sorted by what wants you",
// redrawn to redesign "Graphite & Signal" (Figma "Sidebar / Sessions" 127:28):
// uppercase group labels (NEEDS YOU · RUNNING · IDLE · ARCHIVED) and three row
// shapes whose weight matches how much the session is asking of you.
//
//   NEEDS YOU   a parked approval is an attention CARD: the ask as code, then
//               Allow / Deny / Open — answered from the roster, never opening the
//               session. A question or a failure says what happened instead.
//   RUNNING     name + live elapsed, then what it is doing right now.
//   IDLE / ARCH one line — name + how long it has been settled — plus the
//               uncommitted work line (+184 −52 · 6 files) when there is any.
//
// Every row leads with the Figma State glyph, so the state reads per row as well
// as per heading. What the redesign took off the rows (cwd, branch, model,
// context) lives in the row's hover title (rowTitle) — moved, not lost.

import { GitPullRequest, GitPullRequestDraft } from 'lucide-react';
import type { SessionMeta } from '../../../contract/common';
import { formatRelativeTime, type SessionDerived } from '../../../contract/fleet-board';
import { askLine } from '../../lib/ask-line';
import { useInlineDecision } from '../../lib/hooks/useInlineDecision';
import { askReasonLine } from '../../lib/permission-actions';
import type { RosterAsk } from '../../lib/rosterStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { ProviderMark } from '../../ui/ProviderMark';
import { StateIcon } from '../../ui/StateIcon';
import { Tag } from '../../ui/Tag';
import type { PullSummary } from '../../../contract/github-page';
import { rosterProviderMark, sessionAccountBadge } from '../accounts/accounts';
import { openFeature } from '../cohorte/actions';
import type { CohorteRosterModel } from '../cohorte/linkage';
import '../accounts/accounts.css';
import type { RosterGroupTier } from './group-tier';
import { pullMarkerTitle } from './roster-pulls';
import { activeRetry, retrySubLine } from './retry-status';
import { attentionNote, formatLineCount, rowTitle, workLine } from './roster-row';
import type { RosterPlacement } from './orchestrator-placement';
import { OrchestratorRowBody, QueuedStepRow, ViaLine } from './OrchestratorRows';
import './sidebar.css';
import type { RosterStateNode, SessionState } from './state-groups';
import { TicketKey } from '../jira/TicketKey';
import { noTicketLine, ticketSecondLine } from '../jira/ticket-roster';
import { useJiraStore } from '../../lib/jiraStore';

/** What every row shape needs, whatever its state. */
export interface StateRowContext {
  home: string;
  now: number;
  /** fleet-board's per-session figures — the settled row's diff totals. */
  derived: ReadonlyMap<string, SessionDerived>;
  /** Painted-order index of the row the keyboard cursor is on, or -1. */
  cursorIndex: number;
  activeSessionId: string | null;
  /** The repo label for a session — rendered as a tag only when the roster
   *  actually holds more than one project (12b). */
  projectLabelOf: (session: SessionMeta) => string | null;
  /** The model this session's PROJECT defaults to, or null when it declares
   *  none. Kept for the hover title's sake; the redesign draws no model chip. */
  projectDefaultModelId: (session: SessionMeta) => string | null;
  /** FRAN-57: the account this session's PROJECT defaults to, or undefined —
   *  decides whether the row carries a provider mark (only when off-default). */
  projectAccountIdOf: (session: SessionMeta) => string | undefined;
  paneLabelOf: (session: SessionMeta) => { label: string; accent: boolean; focused: boolean } | null;
  /** session id → the open/draft PR on its branch (useRosterPulls). */
  pulls: ReadonlyMap<string, PullSummary>;
  onSelect: (id: string) => void;
  onContext: (id: string, x: number, y: number) => void;
  /** cohorte-native-v4 FR-35 — absent ⇒ no Cohorte change to the roster. */
  cohorte?: CohorteRosterModel;
  /** orchestrator FR-20 — absent ⇒ no orchestrator nesting, via lines or queued rows. */
  placement?: RosterPlacement;
  /** jira-tickets FR-25: rows nested under their ticket's lead (they read as plain rows). */
  ticketNested?: ReadonlySet<string>;
  /** jira-tickets FR-25: Jira is set up — a row without a ticket says *No ticket*. */
  ticketMode?: boolean;
}

export interface StateRosterBodyProps extends StateRowContext {
  nodes: readonly RosterStateNode[];
  collapsed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** roster-group-tier FR-9/FR-10: independent of `collapsed`, its own slot space. */
  collapsedTiers: ReadonlySet<string>;
  onToggleTier: (key: string) => void;
}

export function StateRosterBody({
  nodes,
  collapsed,
  onToggle,
  collapsedTiers,
  onToggleTier,
  ...row
}: StateRosterBodyProps): JSX.Element {
  // The keyboard cursor indexes the FLAT painted order (flattenStateGroups), so
  // the walk below reproduces it with a running counter rather than an indexOf
  // per row — the roster re-renders on every session event.
  let flatIndex = -1;

  // cohorte-native-v4 FR-35: waiting features with no linked session are project-level rows
  // atop WAITING ON YOU — which gets a heading of its own when no session is in it. No inline
  // Allow/Deny: an answer needs text or a typed confirmation, so the row opens the feature.
  // They lead the painted order, so they take cursor indices 0..n-1 whenever they are shown
  // (rosterCursorRows builds the same list for the keyboard).
  const orphans = row.cohorte?.orphans ?? [];
  const attentionNode = nodes.find((n) => n.state === 'attention');
  const hasAttention = attentionNode !== undefined;
  const orphansShown = !attentionNode || !collapsed.has(attentionNode.key);
  const orphanRows = orphans.map((o, i) => {
    const open = () => openFeature(o.root, o.ticket);
    const classNames = i === row.cursorIndex ? 'roster-row roster-row--attention roster-row--cursor' : 'roster-row roster-row--attention';
    return (
      <div key={`${o.root}:${o.ticket}`} className="roster-row-wrap">
        <div
          className={classNames}
          role="button"
          tabIndex={0}
          title={o.root}
          aria-label={`Cohorte ${o.ticket}: ${o.line}`}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            // The roster's own Enter handler listens on window — keep it from acting twice.
            e.preventDefault();
            e.stopPropagation();
            open();
          }}
        >
          <div className="roster-row__head">
            <StateIcon kind="approval" />
            <span className="roster-row__name truncate">Cohorte</span>
            <Tag title="Cohorte feature">{o.ticket}</Tag>
          </div>
          <div className="roster-row__sub">{o.line}</div>
        </div>
      </div>
    );
  });
  if (orphansShown) flatIndex = orphans.length - 1;

  return (
    <>
      {orphans.length > 0 && !hasAttention && (
        <div className="roster-state roster-state--attention">
          <div className="roster-state__head roster-state__head--attention">
            <span className="roster-state__label">needs you</span>
            <span className="roster-state__count">{orphans.length}</span>
          </div>
          {orphanRows}
        </div>
      )}
      {nodes.map((node) => {
        const isCollapsed = collapsed.has(node.key);
        return (
          <div key={node.key} className={`roster-state roster-state--${node.state}`}>
            <StateHeading node={node} collapsed={isCollapsed} onToggle={() => onToggle(node.key)} />
            {!isCollapsed && node.state === 'attention' && orphanRows}
            {!isCollapsed &&
              (node.tiers
                ? node.tiers.map((tier) => {
                    const tierCollapsed = collapsedTiers.has(tier.key);
                    return (
                      <div key={tier.key} className="roster-group">
                        <GroupHeading tier={tier} collapsed={tierCollapsed} onToggle={() => onToggleTier(tier.key)} />
                        {!tierCollapsed &&
                          tier.sessions.map((session) => {
                            flatIndex += 1;
                            return <PlacedRow key={session.id} session={session} state={node.state} index={flatIndex} {...row} />;
                          })}
                      </div>
                    );
                  })
                : node.sessions.map((session) => {
                    flatIndex += 1;
                    return <PlacedRow key={session.id} session={session} state={node.state} index={flatIndex} {...row} />;
                  }))}
          </div>
        );
      })}
    </>
  );
}

/** roster-group-tier FR-15/FR-16/FR-19: a thin, neutral row — caret, group
 *  name, count. The state heading above it already owns the colour. */
function GroupHeading({ tier, collapsed, onToggle }: { tier: RosterGroupTier; collapsed: boolean; onToggle: () => void }) {
  return (
    <div className="roster-group__head" role="button" aria-expanded={!collapsed} onClick={onToggle}>
      <span className="roster-state__caret">{collapsed ? '▸' : '▾'}</span>
      <span className="roster-group__label">{tier.label}</span>
      <span className="roster-state__count">{tier.sessions.length}</span>
    </div>
  );
}

/** The group label (Graphite/Label). NEEDS YOU takes the attention text colour;
 *  the others stay faint. Collapsed, it grows a caret so the fold is visible. */
function StateHeading({ node, collapsed, onToggle }: { node: RosterStateNode; collapsed: boolean; onToggle: () => void }) {
  return (
    <div
      className={`roster-state__head roster-state__head--${node.state}`}
      role="button"
      aria-expanded={!collapsed}
      title={collapsed ? 'expand' : 'collapse'}
      onClick={onToggle}
    >
      {collapsed && <span className="roster-state__caret">▸</span>}
      <span className="roster-state__label">{node.label}</span>
      <span className="roster-state__count">{node.sessions.length}</span>
    </div>
  );
}

type StateRowProps = { session: SessionMeta; state: SessionState; index: number } & StateRowContext;

/**
 * orchestrator FR-20: a session row plus the queued steps that follow it (not cursor stops) — after
 * the orchestrator's last nested child, or the orchestrator itself when none nests (the placement
 * decides which row carries them).
 */
function PlacedRow(props: StateRowProps) {
  const queued = props.placement?.queued.get(props.session.id);
  if (!queued) return <StateRow {...props} />;
  return (
    <>
      <StateRow {...props} />
      {queued.map((step) => (
        <QueuedStepRow key={step.key} step={step} />
      ))}
    </>
  );
}

function StateRow({ session, state, index, ...ctx }: StateRowProps) {
  const selected = session.id === ctx.activeSessionId;
  const pane = ctx.paneLabelOf(session);
  const parked = useStore((s) => (session.status === 'awaiting_approval' ? s.pendingAsk.get(session.id) : undefined));
  const card = state === 'attention' && parked !== undefined;
  const via = ctx.placement?.via.get(session.id) ?? null;
  const ticketNested = ctx.ticketNested?.has(session.id) ?? false;
  const nested = (ctx.placement?.nested.has(session.id) ?? false) || ticketNested;
  // jira-tickets FR-25: a ticket row leads with its key + summary; a nested one reads as a plain row.
  const ticket: TicketLine = { keyed: session.ticket !== undefined && !ticketNested, noTicket: ctx.ticketMode === true && !session.ticket };
  // jira-cohorte-bridge FR-9c: a host reads `cohorte · <stage> · <drive>` — unless it runs a turn
  // of its own, whose activity wins.
  const hostLine = session.status === 'running' || session.status === 'starting' ? null : (ctx.cohorte?.hostLines.get(session.id) ?? null);
  const classNames = [`roster-row roster-row--${state}`];
  if (card) classNames.push('roster-row--card');
  if (state === 'idle' || state === 'archived') classNames.push('roster-row--quiet');
  if (selected || pane) classNames.push('roster-row--selected');
  if (index === ctx.cursorIndex) classNames.push('roster-row--cursor');
  if (pane?.focused) classNames.push('roster-row--pane-focus');

  const tags = (
    <RowTags
      session={session}
      pane={pane}
      // An orchestrator has no project of its own (FR-28): its scratch cwd would name a fake one.
      projectLabel={session.orchestrator ? null : ctx.projectLabelOf(session)}
      pull={ctx.pulls.get(session.id) ?? null}
      projectAccountId={ctx.projectAccountIdOf(session)}
    />
  );

  return (
    <div className={nested ? 'roster-row-wrap roster-row-wrap--nested' : 'roster-row-wrap'}>
      <div
        className={classNames.join(' ')}
        title={rowTitle(session, ctx.home)}
        onClick={() => ctx.onSelect(session.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          ctx.onContext(session.id, e.clientX, e.clientY);
        }}
      >
        {card ? (
          <AskCard session={session} parked={parked} tags={tags} via={via} now={ctx.now} ticket={ticket} onOpen={() => ctx.onSelect(session.id)} />
        ) : session.orchestrator ? (
          <OrchestratorRowBody
            session={session}
            state={state}
            tags={tags}
            now={ctx.now}
            cohorteAsk={ctx.cohorte?.bySession.get(session.id)?.line ?? null}
          />
        ) : state === 'attention' ? (
          <AttentionBody session={session} tags={tags} via={via} now={ctx.now} ticket={ticket} cohorteAsk={ctx.cohorte?.bySession.get(session.id)?.line ?? null} />
        ) : state === 'running' ? (
          <RunningBody session={session} tags={tags} via={via} now={ctx.now} ticket={ticket} hostLine={hostLine} />
        ) : (
          <QuietBody session={session} state={state} tags={tags} via={via} now={ctx.now} ticket={ticket} derived={ctx.derived.get(session.id)} hostLine={hostLine} />
        )}
      </div>
    </div>
  );
}

/** The badges a row carries whatever its shape: an open PR on its branch, a
 *  non-default account, the project (only when more than one is open) and
 *  which pane holds the session. */
function RowTags({
  session,
  pane,
  projectLabel,
  pull,
  projectAccountId,
}: {
  session: SessionMeta;
  pane: { label: string; accent: boolean; focused: boolean } | null;
  projectLabel: string | null;
  pull: PullSummary | null;
  projectAccountId: string | undefined;
}) {
  const accounts = useStore((s) => s.accounts);
  const accountBadge = sessionAccountBadge(accounts, session);
  const provider = rosterProviderMark(accounts, session, projectAccountId);
  if (!provider && !accountBadge && !projectLabel && !pane && !pull) return null;
  const PullIcon = pull?.state === 'draft' ? GitPullRequestDraft : GitPullRequest;
  return (
    <>
      {provider && <ProviderMark provider={provider} size={12} />}
      {pull && (
        <span className="roster-row__pr" title={pullMarkerTitle(pull)} aria-label={pullMarkerTitle(pull)}>
          <PullIcon size={12} aria-hidden />
        </span>
      )}
      {accountBadge && (
        <span className="acc-badge" title={accountBadge.title}>
          {accountBadge.text}
        </span>
      )}
      {projectLabel && (
        <Tag className="roster-row__project" title={projectLabel}>
          {projectLabel}
        </Tag>
      )}
      {pane && <span className={pane.accent ? 'roster-row__pane roster-row__pane--accent' : 'roster-row__pane'}>{pane.label}</span>}
    </>
  );
}

/** NEEDS YOU without an inline answer: a question or a failure says what happened. */
function AttentionBody({
  session,
  tags,
  via,
  now,
  ticket,
  cohorteAsk,
}: {
  session: SessionMeta;
  tags: JSX.Element;
  via: string | null;
  now: number;
  ticket: TicketLine;
  cohorteAsk: string | null;
}) {
  const note = cohorteAsk ?? attentionNote(session);
  const line = useTicketSub(session, ticket, false, note) ?? note;
  return (
    <>
      <div className="roster-row__head">
        <StateIcon status={session.status} />
        <RowName session={session} ticket={ticket} />
        {tags}
        <span className="app-flex-spacer" />
        <span className="roster-row__age">{formatRelativeTime(session.lastActivityAt, now)}</span>
      </div>
      <ViaLine text={via} />
      <div className={session.status === 'error' ? 'roster-row__sub roster-row__sub--danger' : 'roster-row__sub'}>
        {line}
      </div>
    </>
  );
}

/**
 * The approval card. Once-only decisions: a rule written from a roster row would
 * be a trust decision made without the tool input in front of you — "always"
 * stays in the transcript's own card, which shows it. `Open` is the way in.
 */
function AskCard({
  session,
  parked,
  tags,
  via,
  now,
  ticket,
  onOpen,
}: {
  session: SessionMeta;
  parked: RosterAsk;
  tags: JSX.Element;
  via: string | null;
  now: number;
  ticket: TicketLine;
  onOpen: () => void;
}) {
  const { actions, writable, inFlight, failed, decide } = useInlineDecision(session, parked);
  const line = askLine(parked.ask);
  const reason = askReasonLine(parked.ask);

  return (
    <>
      <div className="roster-row__head">
        <StateIcon kind="approval" />
        <RowName session={session} ticket={ticket} />
        {tags}
        <span className="roster-row__lead truncate">{line.lead.toLowerCase()}</span>
        <span className="roster-row__age">{formatRelativeTime(session.lastActivityAt, now)}</span>
      </div>
      <ViaLine text={via} />
      {ticket.keyed && <div className="roster-row__sub truncate">{session.name}</div>}
      {line.code && (
        <div className="roster-row__command" title={parked.ask.summary || parked.ask.toolName}>
          <code className="truncate">{line.code}</code>
        </div>
      )}
      {reason !== null && (
        <div className="roster-row__reason truncate" title={reason}>
          {reason}
        </div>
      )}
      {failed && <div className="roster-row__failed truncate">{failed}</div>}
      <div className="roster-row__actions" onClick={(e) => e.stopPropagation()}>
        {actions.map((action) => (
          <Button
            key={action.decision}
            size="sm"
            variant={action.allow ? 'attention' : 'secondary'}
            className="roster-row__decide"
            title={action.label}
            disabled={inFlight || !writable}
            onClick={() => decide(action.decision)}
          >
            {action.short}
          </Button>
        ))}
        <Button size="sm" variant="ghost" title="open the session" onClick={onOpen}>
          Open
        </Button>
      </div>
    </>
  );
}

/** RUNNING. Live numbers — the only rows whose numbers move: elapsed since the
 *  turn began, and what it is doing right now. */
function RunningBody({
  session,
  tags,
  via,
  now,
  ticket,
  hostLine,
}: {
  session: SessionMeta;
  tags: JSX.Element;
  via: string | null;
  now: number;
  ticket: TicketLine;
  hostLine: string | null;
}) {
  const since = useStore((s) => s.runningSince.get(session.id));
  const activity = useStore((s) => s.sessionActivity.get(session.id));
  // audit C4: a turn waiting out a provider retry is not working — say so.
  const retry = activeRetry(session);
  const sub = useTicketSub(session, ticket, false, retry ? retrySubLine(retry, now) : (activity ?? null));
  const line = hostLine ?? sub;
  return (
    <>
      <div className="roster-row__head">
        <StateIcon status={session.status} />
        <RowName session={session} ticket={ticket} />
        {tags}
        <span className="app-flex-spacer" />
        <span className="roster-row__age roster-row__age--live">{formatRelativeTime(since ?? session.lastActivityAt, now)}</span>
      </div>
      <ViaLine text={via} />
      {retry ? (
        <div className="roster-row__sub roster-row__sub--retry truncate">{line ?? retrySubLine(retry, now)}</div>
      ) : (
        (line ?? activity) && <div className="roster-row__sub truncate">{line ?? activity}</div>
      )}
    </>
  );
}

/** IDLE / ARCHIVED: one line, plus the uncommitted work when there is any. A
 *  turn that finished while you were elsewhere reads as news until you open it:
 *  the Done glyph, the name at full strength, and a `done` tag (Figma 127:28). */
function QuietBody({
  session,
  state,
  tags,
  via,
  now,
  ticket,
  derived,
  hostLine,
}: {
  session: SessionMeta;
  state: SessionState;
  tags: JSX.Element;
  via: string | null;
  now: number;
  ticket: TicketLine;
  derived: SessionDerived | undefined;
  hostLine: string | null;
}) {
  const work = workLine(derived);
  const sub = useTicketSub(session, ticket, true, null);
  const line = hostLine ?? sub;
  const unseen = useStore((s) => s.unseenTurns[session.id] === true);
  return (
    <>
      <div className="roster-row__head">
        {unseen ? <StateIcon kind="done" title="Turn finished" /> : <StateIcon status={session.status} />}
        <RowName session={session} ticket={ticket} quiet={!unseen} />
        {tags}
        <span className="app-flex-spacer" />
        {unseen && <span className="roster-row__finished" title="Turn finished while you were elsewhere — open to clear">done</span>}
        <span className="roster-row__age" title={state === 'archived' ? 'done' : 'idle'}>
          {formatRelativeTime(session.lastActivityAt, now)}
        </span>
      </div>
      <ViaLine text={via} />
      {line && <div className="roster-row__sub truncate">{line}</div>}
      {work && (
        <div className="roster-row__work">
          <span className="roster-row__add">+{formatLineCount(work.added)}</span>
          <span className="roster-row__del">−{formatLineCount(work.deleted)}</span>
          <span className="roster-row__sep">·</span>
          <span className="truncate">{work.note}</span>
        </div>
      )}
    </>
  );
}

/** jira-tickets FR-25: how a row carries its ticket — keyed (lead or own row) or *No ticket*. */
interface TicketLine {
  keyed: boolean;
  noTicket: boolean;
}

/** The row's title: `Ticket key` + summary for a keyed ticket row, the session name otherwise. */
function RowName({ session, ticket, quiet = false }: { session: SessionMeta; ticket: TicketLine; quiet?: boolean }) {
  const cls = `roster-row__name truncate${quiet ? ' roster-row__name--quiet' : ''}`;
  if (!ticket.keyed || !session.ticket) return <span className={cls}>{session.name}</span>;
  return (
    <>
      <TicketKey value={session.ticket.key} className="roster-row__key" />
      <span className={cls} title={session.ticket.summary}>
        {session.ticket.summary}
      </span>
    </>
  );
}

/**
 * FR-25's second line, or null when the row keeps today's: a keyed row reads
 * `<session> · <activity>` (or a settled row's derived line), a row without a ticket in ticket
 * mode reads `No ticket · <activity>`.
 */
function useTicketSub(session: SessionMeta, ticket: TicketLine, settled: boolean, activity: string | null): string | null {
  const ticketId = ticket.keyed ? session.ticket?.id : undefined;
  const work = useJiraStore((s) => (ticketId ? s.work[ticketId] : undefined));
  const handBackStatus = useJiraStore((s) => s.settings?.writes.handBackStatus ?? null);
  if (ticket.keyed) return ticketSecondLine({ session, settled, activity, work, handBackStatus });
  if (ticket.noTicket) return noTicketLine(activity);
  return null;
}
