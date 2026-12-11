// One session in the live roster — Figma "Roster Live / Row" (415:42574). Tile on the left (which
// project, what state), body on the right: a head line, then what that state has to say.
//
//   NEEDS YOU  a tinted card. An approval carries its command and Allow / Deny; a question quotes
//              itself; a failure gives its first line, on the danger tint.
//   RUNNING    the step in flight and a caret, subagent dots beside the clock.
//   settled    one line — plus the diffstat while work is uncommitted.
//
// What a row leaves out (cwd, branch, model, context) is in its hover title (rowTitle).

import type { SessionMeta } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import { useInlineDecision } from '../../lib/hooks/useInlineDecision';
import { useJiraStore } from '../../lib/jiraStore';
import { askReasonLine } from '../../lib/permission-actions';
import type { RosterAsk } from '../../lib/rosterStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Caret } from '../../ui/Loaders';
import { ProjectTile } from '../../ui/ProjectTile';
import { sessionStateLabel, stateKindForStatus } from '../../ui/state-kind';
import { noTicketLine, ticketSecondLine } from '../jira/ticket-roster';
import { splitActivity } from './activity';
import { ConductorCard } from './ConductorCard';
import { activeRetry, retrySubLine } from './retry-status';
import { rowClassNames, type RosterRowContext } from './roster-context';
import type { RosterMotionKind } from './roster-motion';
import { askPill, attentionNote, diffBlocks, formatLineCount, rowTitle, workLine } from './roster-row';
import { RowHead } from './RowHead';
import type { SessionState } from './state-groups';

/** jira-tickets FR-25: how a row carries its ticket — keyed (lead or own row) or *No ticket*. */
interface TicketLine {
  keyed: boolean;
  noTicket: boolean;
}

interface BodyProps {
  session: SessionMeta;
  ctx: RosterRowContext;
  ticket: TicketLine;
}

export function RosterRow({ session, state, ctx }: { session: SessionMeta; state: SessionState; ctx: RosterRowContext }): JSX.Element {
  const parked = useStore((s) => (session.status === 'awaiting_approval' ? s.pendingAsk.get(session.id) : undefined));
  const cohorteAsk = ctx.cohorte.bySession.get(session.id)?.line ?? null;
  if (session.orchestrator) {
    return <ConductorCard session={session} state={state} ctx={ctx} note={cohorteAsk} ask={parked ? <AskBody session={session} parked={parked} /> : null} />;
  }
  const nested = ctx.ticketNested.has(session.id);
  const tone = state !== 'attention' ? null : session.status === 'error' && !cohorteAsk ? 'danger' : 'attention';
  const motion = ctx.motionOf(session.id);
  // A ticket row leads with its key + summary; a nested one reads as a plain row.
  const ticket: TicketLine = { keyed: session.ticket !== undefined && !nested, noTicket: ctx.ticketMode && !session.ticket };
  const body: BodyProps = { session, ctx, ticket };

  return (
    <div className={nested ? 'roster-row-wrap roster-row-wrap--nested' : 'roster-row-wrap'}>
      <div
        className={rowClassNames(session, ctx, tone, motion)}
        title={rowTitle(session, ctx.home)}
        onClick={() => ctx.onSelect(session.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          ctx.onContext(session.id, e.clientX, e.clientY);
        }}
      >
        {state === 'attention' ? (
          <AttentionRow {...body} parked={parked} cohorteAsk={cohorteAsk} />
        ) : state === 'running' ? (
          <RunningRow {...body} />
        ) : (
          <SettledRow {...body} motion={motion} archived={state === 'archived'} />
        )}
      </div>
    </div>
  );
}

function AttentionRow({ session, ctx, ticket, parked, cohorteAsk }: BodyProps & { parked: RosterAsk | undefined; cohorteAsk: string | null }) {
  const question = useStore((s) => s.pendingQuestion.get(session.id)?.text ?? null);
  const ticketLine = useTicketLine(session, ticket, false, null);
  return (
    <>
      <ProjectTile
        {...ctx.tileOf(session)}
        state={cohorteAsk && !parked ? 'approval' : stateKindForStatus(session.status)}
        stateTitle={sessionStateLabel(session.status)}
      />
      <div className="roster-row__body">
        <RowHead session={session} ctx={ctx} keyed={ticket.keyed} clock={formatRelativeTime(session.lastActivityAt, ctx.now)} />
        <ViaLine text={ctx.placement.via.get(session.id)} />
        {ticketLine && (ticket.keyed || !parked) && <div className="roster-row__sub truncate">{ticketLine}</div>}
        {parked ? (
          <AskBody session={session} parked={parked} />
        ) : (
          <AttentionNote
            text={cohorteAsk ?? attentionNote(session, question)}
            kind={cohorteAsk ? 'note' : session.status === 'error' ? 'danger' : session.status === 'awaiting_input' ? 'question' : 'note'}
          />
        )}
      </div>
    </>
  );
}

/** A question quotes itself on two lines at most; a failure or any other note takes one. */
export function AttentionNote({ text, kind }: { text: string; kind: 'question' | 'danger' | 'note' }): JSX.Element {
  if (kind === 'question') {
    return (
      <div className="roster-row__quote" title={text}>
        <span>{text}</span>
      </div>
    );
  }
  return (
    <div className={kind === 'danger' ? 'roster-row__note roster-row__note--danger truncate' : 'roster-row__note truncate'} title={text}>
      {text}
    </div>
  );
}

/**
 * The parked ask: what it wants to run, and Allow / Deny. Once-only decisions — "always" writes a
 * rule, a trust decision that stays in the transcript's own card, beside the full tool input.
 * Clicking anywhere else on the row opens the session, so there is no Open button.
 */
function AskBody({ session, parked }: { session: SessionMeta; parked: RosterAsk }) {
  const { actions, writable, inFlight, failed, decide } = useInlineDecision(session, parked);
  const pill = askPill(parked.ask);
  const reason = askReasonLine(parked.ask);
  return (
    <>
      <div className="roster-row__command" title={parked.ask.summary || parked.ask.toolName}>
        <code className="truncate">
          {pill.prefix && <span className="roster-row__command-prefix">{pill.prefix} </span>}
          {pill.text}
        </code>
      </div>
      {reason !== null && (
        <div className="roster-row__sub truncate" title={reason}>
          {reason}
        </div>
      )}
      {failed && <AttentionNote text={failed} kind="danger" />}
      <div className="roster-row__actions" onClick={(e) => e.stopPropagation()}>
        {actions.map((action) => (
          <Button
            key={action.decision}
            size="sm"
            variant={action.allow ? 'attention' : 'ghost'}
            className="roster-row__decide"
            title={action.label}
            disabled={inFlight || !writable}
            onClick={() => decide(action.decision)}
          >
            {action.short}
          </Button>
        ))}
      </div>
    </>
  );
}

/** RUNNING: the only rows whose numbers move. */
function RunningRow({ session, ctx, ticket }: BodyProps) {
  const since = useStore((s) => s.runningSince.get(session.id));
  const activity = useStore((s) => s.sessionActivity.get(session.id) ?? null);
  // jira-cohorte-bridge FR-9c: a host reads `cohorte · <stage> · <drive>` — unless it runs a turn
  // of its own, whose activity wins.
  const live = session.status === 'running' || session.status === 'starting';
  const hostLine = live ? null : (ctx.cohorte.hostLines.get(session.id) ?? null);
  // audit C4: a turn waiting out a provider retry is not working — say so.
  const retry = activeRetry(session);
  const retryLine = retry ? retrySubLine(retry, ctx.now) : null;
  const ticketLine = useTicketLine(session, ticket, false, retryLine ?? activity);
  const step = splitActivity(activity ?? '');
  return (
    <>
      <ProjectTile {...ctx.tileOf(session)} state="running" stateTitle={sessionStateLabel(session.status)} />
      <div className="roster-row__body">
        <RowHead
          session={session}
          ctx={ctx}
          keyed={ticket.keyed}
          agents={ctx.derived.get(session.id)?.runningAgentCount ?? 0}
          clock={since !== undefined ? formatElapsed(ctx.now - since) : formatRelativeTime(session.lastActivityAt, ctx.now)}
          live
        />
        <ViaLine text={ctx.placement.via.get(session.id)} />
        {hostLine ? (
          <div className="roster-row__sub truncate">{hostLine}</div>
        ) : retryLine ? (
          <div className="roster-row__step roster-row__step--retry">
            <span className="truncate">{ticketLine ?? retryLine}</span>
          </div>
        ) : (
          <div className="roster-row__step">
            {ticketLine ? (
              <span className="truncate">{ticketLine}</span>
            ) : (
              <>
                {step.verb && <span>{step.verb}</span>}
                {step.target && <span className="roster-row__target truncate">{step.target}</span>}
              </>
            )}
            <Caret className="roster-row__caret" />
          </div>
        )}
      </div>
    </>
  );
}

/**
 * IDLE / ARCHIVED. A turn that finished while you were elsewhere reads as news until you open it:
 * the Done badge and the name at full strength.
 */
function SettledRow({ session, ctx, ticket, motion, archived }: BodyProps & { motion: RosterMotionKind | null; archived: boolean }) {
  const work = workLine(ctx.derived.get(session.id));
  const ticketLine = useTicketLine(session, ticket, true, null);
  const line = ctx.cohorte.hostLines.get(session.id) ?? ticketLine;
  const unseen = useStore((s) => s.unseenTurns[session.id] === true);
  return (
    <>
      <ProjectTile
        {...ctx.tileOf(session)}
        state={unseen ? 'done' : stateKindForStatus(session.status)}
        stateTitle={unseen ? 'Turn finished while you were elsewhere — open to clear' : archived ? 'Archived' : sessionStateLabel(session.status)}
        dim={!unseen && !work}
        pop={motion === 'done'}
      />
      <div className="roster-row__body">
        <RowHead
          session={session}
          ctx={ctx}
          keyed={ticket.keyed}
          weight={unseen ? 'strong' : work ? 'normal' : 'quiet'}
          clock={formatRelativeTime(session.lastActivityAt, ctx.now)}
        />
        <ViaLine text={ctx.placement.via.get(session.id)} />
        {line && <div className="roster-row__sub truncate">{line}</div>}
        {work && (
          <div className="roster-row__work" title={`+${work.added} −${work.deleted} · ${work.note}, uncommitted`}>
            <span className="roster-row__diffstat" aria-hidden>
              {diffBlocks(work.added, work.deleted).map((kind, i) => (
                <i key={i} className={`roster-row__block roster-row__block--${kind}`} />
              ))}
            </span>
            <span className="roster-row__add">+{formatLineCount(work.added)}</span>
            <span className="roster-row__del">−{formatLineCount(work.deleted)}</span>
            <span className="truncate">· {work.note}</span>
          </div>
        )}
      </div>
    </>
  );
}

/** A child painted outside its conductor's tree says whose it is. */
function ViaLine({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <div className="roster-row__via truncate" title={text}>
      {text}
    </div>
  );
}

/**
 * FR-25's second line, or null when the row keeps its own: a keyed row reads
 * `<session> · <activity>` (or a settled row's derived line), a row without a ticket in ticket
 * mode reads `No ticket · <activity>`.
 */
function useTicketLine(session: SessionMeta, ticket: TicketLine, settled: boolean, activity: string | null): string | null {
  const ticketId = ticket.keyed ? session.ticket?.id : undefined;
  const work = useJiraStore((s) => (ticketId ? s.work[ticketId] : undefined));
  const handBackStatus = useJiraStore((s) => s.settings?.writes.handBackStatus ?? null);
  if (ticket.keyed) return ticketSecondLine({ session, settled, activity, work, handBackStatus });
  if (ticket.noTicket) return noTicketLine(activity);
  return null;
}
