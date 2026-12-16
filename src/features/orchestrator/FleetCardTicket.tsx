// jira-epic-cohorte FR-41 – FR-43a, brief §74 (Figma 74 449:47612, 74b 457:52179) — an epic's fleet
// cards: a ticket under way, merged, failed, or queued with what holds it. Same frame and head as a
// session step's card (60c); the words come from ticket-card-view.ts, the state from cohorte's
// documents. *Needs you* is FleetCardTicketAsk.tsx.

import { ShieldCheck } from 'lucide-react';
import { memo, useState } from 'react';
import type { FleetState, FleetStep } from '../../../contract/orchestrator';
import { deepEqual } from '../../lib/deep-equal';
import { useStore } from '../../lib/store';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { Caret } from '../../ui/Loaders';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { openFeature, startConfirm } from '../cohorte/actions';
import { requestCohorteSettings } from '../cohorte/settings-request';
import { useCohorteRun } from '../cohorte/useCohorteRun';
import { confirmLock, confirmLockLine } from '../../lib/confirm-lock';
import ConfirmStrip from '../cohorte/ConfirmStrip';
import { sameCardProps, type FleetCardProps, type FleetDep } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { CardDiff } from './FleetCardWork';
import { keyOf, openTicket } from './ticket-open';
import {
  closeRefusedLine,
  cohorteLine,
  cp0ClickError,
  mergedLine,
  pauseLine,
  startedWithoutLine,
  ticketCost,
  ticketFailure,
  ticketHoldLine,
  ticketSteps,
  ticketTitle,
  unmergedAsk,
  type TicketStepRow,
} from './ticket-card-view';
import { useTicketCommand } from './useTicketCommand';
import { useTicketFeature } from './useTicketFeature';
import './fleet-card-ticket.css';

export interface TicketCardProps extends FleetCardProps {
  fleet: FleetState;
}

const sameTicketProps = (a: TicketCardProps, b: TicketCardProps) => sameCardProps(a, b) && a.fleet === b.fleet;

// ---------- under way ----------

export const FleetCardTicketActive = memo(function FleetCardTicketActive({ card, motion, fleet }: TicketCardProps): JSX.Element {
  const { step, child } = card;
  const feature = useTicketFeature(step);
  const f = feature?.feature;
  const framing = f?.phase === 'framing';
  const leadRun = useCohorteRun({
    root: step.step.ticket?.root ?? '',
    projectId: framing ? f?.projectId : null,
    runId: framing ? f?.leadRunId : null,
    sessionId: child?.id,
    stamp: f?.updatedAt ?? '',
    live: framing,
  });
  const line = cohorteLine(step, feature);
  const steps = ticketSteps(feature, leadRun);
  const without = startedWithoutLine(step, fleet);
  const pause = pauseLine(step.cohorte);
  const refused = closeRefusedLine(step.cohorte);
  return (
    <FleetCardFrame card={card} motion={motion}>
      <FleetCardHead card={card} name={ticketTitle(step)} line={line.text} extra={line.behind} />
      {refused && <div className="fleet-ticket__note fleet-ticket__note--danger" role="status">{refused}</div>}
      {without && <div className="fleet-ticket__note">{without}</div>}
      {pause && <div className="fleet-ticket__note">{pause}</div>}
      {(steps.settled.length > 0 || steps.live) && <TicketStepList settled={steps.settled} live={steps.live} />}
      <footer className="fleet-card__foot">
        {child ? <CardDiff child={child} /> : <span className="fleet-card__note">no changes yet</span>}
        <span className="fleet__gap" />
        <span className="fleet-ticket__cost">{ticketCost(step, feature)}</span>
        <Button size="sm" variant="ghost" onClick={() => openTicket(card)}>
          Open
        </Button>
      </footer>
    </FleetCardFrame>
  );
}, sameTicketProps);

function TicketStepList({ settled, live }: { settled: readonly TicketStepRow[]; live: { verb: string; target: string } | null }) {
  return (
    <ul className="fleet-steps">
      {settled.map((row) => (
        <li key={row.key} className={row.figure.startsWith('failed') ? 'fleet-steps__row fleet-steps__row--failed' : 'fleet-steps__row'}>
          <span className="fleet-steps__verb truncate">{row.verb}</span>
          {row.target && <span className="fleet-steps__target truncate" title={row.target}>{row.target}</span>}
          <span className="fleet__gap" />
          {row.figure && <span className="fleet-steps__result">{row.figure}</span>}
        </li>
      ))}
      {live && (
        <li className="fleet-steps__row fleet-steps__row--live">
          <span className="fleet-steps__verb truncate">{live.verb}</span>
          {live.target && <span className="fleet-steps__target truncate" title={live.target}>{live.target}</span>}
          <Caret className="fleet-steps__caret" />
        </li>
      )}
    </ul>
  );
}

// ---------- merged ----------

export const FleetCardTicketDone = memo(function FleetCardTicketDone({ card, motion, fleet }: TicketCardProps): JSX.Element {
  const { step, child } = card;
  const feature = useTicketFeature(step);
  const line = mergedLine(step, feature);
  const t = step.step.ticket;
  const without = startedWithoutLine(step, fleet);
  const pause = pauseLine(step.cohorte);
  return (
    <FleetCardFrame card={card} motion={motion}>
      <FleetCardHead card={card} name={ticketTitle(step)} line={line.text} />
      {without && <div className="fleet-ticket__note">{without}</div>}
      {pause && <div className="fleet-ticket__note">{pause}</div>}
      <footer className="fleet-card__foot">
        {child ? <CardDiff child={child} clean="no changes" /> : <span className="fleet-card__note">{ticketCost(step, feature)}</span>}
        <span className="fleet__gap" />
        {child && <span className="fleet-ticket__cost">{ticketCost(step, feature)}</span>}
        {line.problem && t?.cohorteId ? (
          <Button size="sm" variant="ghost" onClick={() => openFeature(t.root, t.cohorteId as string)}>
            Open in cohorte
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => openTicket(card)}>
            Open
          </Button>
        )}
      </footer>
    </FleetCardFrame>
  );
}, sameTicketProps);

// ---------- failed ----------

export const FleetCardTicketFailed = memo(function FleetCardTicketFailed({ card, motion, fleet }: TicketCardProps): JSX.Element {
  const { step } = card;
  const feature = useTicketFeature(step);
  const cmd = useTicketCommand(fleet.orchestratorId, step);
  const failure = ticketFailure(step, feature);
  const without = startedWithoutLine(step, fleet);
  return (
    <FleetCardFrame card={card} motion={motion}>
      <FleetCardHead card={card} name={ticketTitle(step)} line={failure.line} extra={cohorteLine(step, feature).behind} />
      {without && <div className="fleet-ticket__note">{without}</div>}
      {cmd.refused && <div className="fleet-ticket__note">{cmd.refused}</div>}
      <footer className="fleet-card__foot">
        <span className="fleet-ticket__cost">{ticketCost(step, feature)}</span>
        <span className="fleet__gap" />
        <Button size="sm" variant="ghost" busy={cmd.pending === 'drop'} disabled={cmd.pending !== null} onClick={cmd.drop}>
          Drop
        </Button>
        <Button size="sm" variant="ghost" onClick={() => openTicket(card)}>
          Open
        </Button>
        {failure.retry && (
          <Button size="sm" busy={cmd.pending === 'retry'} disabled={cmd.pending !== null} onClick={cmd.retry}>
            Retry
          </Button>
        )}
      </footer>
    </FleetCardFrame>
  );
}, sameTicketProps);

// ---------- queued ----------

export interface TicketQueuedProps extends TicketCardProps {
  deps: readonly FleetDep[];
}

export const FleetCardTicketQueued = memo(
  function FleetCardTicketQueued({ card, motion, fleet, deps }: TicketQueuedProps): JSX.Element {
    const { step } = card;
    const cmd = useTicketCommand(fleet.orchestratorId, step);
    const account = useStore((s) => s.accounts.find((a) => a.id === step.step.ticket?.accountId)?.label ?? null);
    const hold = ticketHoldLine(step, fleet, account);
    // A refusal keeps its own line in place of the hold's (74b: "the card keeps this line").
    const text = cmd.refused ?? hold.text;
    const summary = step.step.ticket?.ref.summary ?? step.step.task;
    const without = startedWithoutLine(step, fleet);
    return (
      <FleetCardFrame card={card} motion={motion}>
        <FleetCardHead card={card} name={ticketTitle(step)} line={summary} />
        {without && <div className="fleet-ticket__note">{without}</div>}
        {text && <div className={`fleet-ticket__hold fleet-ticket__hold--${cmd.refused ? 'muted' : hold.tone}`}>{text}</div>}
        {cmd.asking && <UnmergedAsk keys={cmd.asking} onKeep={cmd.keepWaiting} onStart={cmd.startWithout} busy={cmd.pending === 'start'} />}
        <footer className="fleet-card__foot">
          {deps.length > 0 && (
            <ul className="fleet-wait__deps" aria-label="Waits on">
              {deps.map((dep) => (
                <TicketDependency key={dep.key} dep={dep} step={fleet.steps.find((s) => s.key === dep.key)} />
              ))}
            </ul>
          )}
          <span className="fleet__gap" />
          {hold.settings && (
            <Button size="sm" variant="ghost" onClick={() => requestCohorteSettings()}>
              Open Settings
            </Button>
          )}
          {!cmd.asking && hold.action === 'backlog' && <Cp0Button step={step} fleet={fleet} />}
          {!cmd.asking && hold.action !== 'backlog' && (
            <Button size="sm" variant="ghost" busy={cmd.pending === 'start'} disabled={cmd.pending !== null} onClick={cmd.start}>
              {hold.action === 'tryAgain' ? 'Try again' : 'Start now'}
            </Button>
          )}
          <button
            type="button"
            className="fleet-wait__drop"
            aria-label={`Drop ${ticketTitle(step)}`}
            title="Drop this ticket from the epic"
            disabled={cmd.pending !== null}
            onClick={cmd.drop}
          >
            <Icon name="x" size={12} />
          </button>
        </footer>
        {hold.action === 'backlog' && <Cp0Strip step={step} />}
      </FleetCardFrame>
    );
  },
  (a, b) => sameTicketProps(a, b) && deepEqual(a.deps, b.deps),
);

/** FR-43's first click: what is not merged, what it means, and the choice. */
function UnmergedAsk({ keys, onKeep, onStart, busy }: { keys: readonly string[]; onKeep: () => void; onStart: () => void; busy: boolean }) {
  return (
    <div className="fleet-ticket__ask" role="group" aria-label="Start without a dependency">
      <span className="fleet-ticket__ask-text">{unmergedAsk(keys)}</span>
      <span className="fleet-ticket__ask-actions">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onKeep}>
          Keep waiting
        </Button>
        <Button size="sm" variant="secondary" busy={busy} onClick={onStart}>
          Start without it
        </Button>
      </span>
    </div>
  );
}

function TicketDependency({ dep, step }: { dep: FleetDep; step: FleetStep | undefined }) {
  const key = step?.step.ticket?.ref.key ?? dep.name;
  return (
    <li className={dep.gone ? 'fleet-wait__dep fleet-wait__dep--gone' : 'fleet-wait__dep'} title={dep.gone ? `${key} · ${dep.gone}` : key}>
      <StateIcon kind={dep.state} size={11} title={dep.gone ?? dep.state} />
      <span className="truncate">{key}</span>
      {dep.gone === 'dropped' && <span className="fleet-wait__why">dropped</span>}
    </li>
  );
}

/**
 * **Move to backlog…** — cohorte's CP0, typed by the user in the strip (cohorte-native-v4 FR-16). One
 * confirmation per root (FR-40): another one open disables it and says whose.
 */
export function Cp0Button({ step, fleet }: { step: FleetStep; fleet: FleetState }): JSX.Element | null {
  const t = step.step.ticket;
  const root = t?.root ?? '';
  const id = t?.cohorteId ?? '';
  const open = useCohorteStore((s) => s.confirms[root]);
  const [error, setError] = useState<string | null>(null);
  if (!t?.cohorteId) return null;
  const mine = open?.ticket === id;
  const lock = confirmLock(open, id);
  return (
    <>
      {!mine && !lock && <span className="cohorte-card__yes-hint">confirm by typing yes</span>}
      <Button size="sm" variant="attention" disabled={mine || lock !== null} title={lock ? confirmLockLine(keyOf(fleet, lock.ticket)) : undefined} onClick={() => {
          setError(null);
          void startConfirm(root, { kind: 'cp0', ticket: id, to: 'backlog' }).then((err) => setError(cp0ClickError(err)));
        }}
      >
        <ShieldCheck size={12} aria-hidden />
        Move to backlog…
      </Button>
      {error && <div className="fleet-ticket__note" role="alert">{error}</div>}
    </>
  );
}


/** The strip of this ticket's own confirmation, in its card (brief 74c: it replaces the footer's answers). */
export function Cp0Strip({ step }: { step: FleetStep }): JSX.Element | null {
  const t = step.step.ticket;
  const mine = useCohorteStore((s) => (t?.cohorteId ? s.confirms[t.root]?.ticket === t.cohorteId : false));
  return mine && t ? <ConfirmStrip root={t.root} /> : null;
}
