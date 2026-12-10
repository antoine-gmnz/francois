// orchestrator §8 "60" — the Fleet pane (Figma 330:31057, light 335:31569): the meter strip, then
// one card per fleet step in plan order. The words and the card kinds are fleet-view.ts's; the
// child's live lines (tool in flight, diff, context, the parked ask) come from the sessions store,
// each card selecting only its own child so one child's stream re-renders one card.
//
// A child's approval is answered here through useInlineDecision — the same path, and the same
// once-only decisions, as the roster's NEEDS YOU card (FR-22). Nothing here merges anything.

import { useMemo, useRef, useState } from 'react';
import type { SessionId, SessionMeta } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { FleetState } from '../../../contract/orchestrator';
import { orchestratorDropStep, orchestratorSetLimits, orchestratorStartNow } from '../../lib/api';
import { askLine } from '../../lib/ask-line';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useInlineDecision } from '../../lib/hooks/useInlineDecision';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import type { RosterAsk } from '../../lib/rosterStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Meter } from '../../ui/Meter';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import {
  afterLabel,
  fleetAskBlock,
  fleetCards,
  fleetContext,
  fleetCountItems,
  fleetCounts,
  fleetDiffLine,
  parallelMeter,
  queuedLine,
  startNowRefusal,
  stepWhere,
  tokenMeter,
  type FleetCard,
  type FleetCountKey,
} from './fleet-view';
import { LimitSteppers } from './LimitSteppers';
import { openChild } from './open-child';
import { stepLimit, validateLimits, type LimitValues } from './orchestrator-form';
import './fleet.css';

export interface FleetPaneProps {
  orchestratorId: SessionId;
  /** Below 840px of window (design brief §Responsive): no diff/context line, counts-only strip. */
  compact?: boolean;
}

const COUNT_GLYPH: Record<FleetCountKey, StateKind> = {
  running: 'running',
  needsYou: 'approval',
  done: 'done',
  queued: 'pending',
  failed: 'failed',
};

export function FleetPane({ orchestratorId, compact = false }: FleetPaneProps) {
  const fleet = useOrchestratorStore((s) => s.fleets[orchestratorId]);
  const sessions = useStore((s) => s.sessions);
  const cards = useMemo(() => fleetCards(fleet, sessions), [fleet, sessions]);
  // One clock for the pane: every second while a card shows a live elapsed, else slow enough
  // that the settled ages (`done 6m`) still age — the Overview's cadence.
  const live = cards.some((c) => c.kind === 'active' || c.kind === 'needsYou');
  const now = useElapsedClock(cards.length > 0, live ? 1000 : 30_000);

  return (
    <section className={compact ? 'fleet fleet--compact' : 'fleet'} aria-label="Fleet">
      {fleet && <FleetStrip fleet={fleet} cards={cards} compact={compact} />}
      <div className="fleet__list">
        {cards.length === 0 ? (
          <div className="fleet__empty">No sessions yet — the orchestrator will propose a plan.</div>
        ) : (
          fleet && cards.map((card) => <FleetCardRow key={card.key} card={card} cards={cards} fleet={fleet} now={now} />)
        )}
      </div>
    </section>
  );
}

// ---------- the meter strip (331:30941) ----------

function FleetStrip({ fleet, cards, compact }: { fleet: FleetState; cards: readonly FleetCard[]; compact: boolean }) {
  const counts = fleetCountItems(fleetCounts(cards));
  const parallel = parallelMeter(fleet.meters);
  const tokens = tokenMeter(fleet.meters);
  return (
    <div className="fleet__strip">
      <div className="fleet__counts">
        {counts.map((c) => (
          <span key={c.key} className={`fleet__count fleet__count--${c.key}`}>
            <StateIcon kind={COUNT_GLYPH[c.key]} size={11} />
            {c.label}
          </span>
        ))}
        {fleet.paused && <span className="fleet__count fleet__count--paused">paused</span>}
      </div>
      <span className="fleet__gap" />
      {!compact && (
        <>
          <span className="fleet__meter">
            <span className="fleet__meter-label">Parallel</span>
            <Meter fraction={parallel.fraction} width={36} className="fleet__bar fleet__bar--running" />
            <span className="fleet__meter-value">{parallel.text}</span>
          </span>
          <span className="fleet__meter" title={tokens.title ?? undefined}>
            <span className="fleet__meter-label">Tokens</span>
            <Meter fraction={tokens.fraction} width={36} className="fleet__bar" />
            <span className="fleet__meter-value">{tokens.text}</span>
          </span>
        </>
      )}
      <LimitsControl fleet={fleet} />
    </div>
  );
}

/** FR-27: the three limits, raised or lowered mid-run. Seeded from the live meters (the config is
 *  fetched once and goes stale after the first change). A lower limit stops nothing. */
function LimitsControl({ fleet }: { fleet: FleetState }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, { onEscape: () => setOpen(false), onOutsideClick: () => setOpen(false), enabled: open });
  return (
    <div className="fleet__limits" ref={ref}>
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Limits
      </Button>
      {open && <LimitsPopover fleet={fleet} onDone={() => setOpen(false)} />}
    </div>
  );
}

function LimitsPopover({ fleet, onDone }: { fleet: FleetState; onDone: () => void }) {
  const live: LimitValues = { maxParallel: fleet.meters.maxParallel, maxSessions: fleet.meters.maxSessions, tokenBudget: fleet.meters.tokenBudget };
  const [limits, setLimits] = useState<LimitValues>(live);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = limits.maxParallel !== live.maxParallel || limits.maxSessions !== live.maxSessions || limits.tokenBudget !== live.tokenBudget;

  const save = async () => {
    const invalid = validateLimits(limits);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError(null);
    const res = await useOrchestratorStore
      .getState()
      .runFleetCommand(fleet.orchestratorId, () => orchestratorSetLimits({ orchestratorId: fleet.orchestratorId, limits }));
    setSaving(false);
    if (res.ok) onDone();
    else setError(res.error.message);
  };

  return (
    <div className="fleet__popover" role="dialog" aria-label="Fleet limits">
      <LimitSteppers
        limits={limits}
        disabled={saving}
        onStep={(k, d) => {
          setLimits((l) => stepLimit(l, k, d));
          setError(null);
        }}
      />
      <div className="fleet__popover-note">A lower limit never stops a session already running.</div>
      {error && <div className="fleet__error">{error}</div>}
      <div className="fleet__popover-foot">
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="secondary" busy={saving} disabled={!changed} onClick={() => void save()}>
          Apply
        </Button>
      </div>
    </div>
  );
}

// ---------- one card (331:30976 …) ----------

const GLYPH: Record<FleetCard['kind'], StateKind> = {
  active: 'running',
  needsYou: 'approval',
  done: 'done',
  failed: 'failed',
  queued: 'pending',
};

function FleetCardRow({ card, cards, fleet, now }: { card: FleetCard; cards: readonly FleetCard[]; fleet: FleetState; now: number }) {
  const { step, kind, child } = card;
  const childId = child?.id ?? '';
  const derived = useStore((s) => (childId ? s.derived.get(childId) : undefined));
  const activity = useStore((s) => (childId && kind === 'active' ? s.sessionActivity.get(childId) : undefined));
  const since = useStore((s) => (childId && kind !== 'queued' ? s.runningSince.get(childId) : undefined));
  const parked = useStore((s) => (childId && card.ask === 'approval' ? s.pendingAsk.get(childId) : undefined));

  const glyph = kind === 'needsYou' && card.ask === 'question' ? 'question' : GLYPH[kind];
  const diff = fleetDiffLine(derived);
  const context = kind === 'active' ? fleetContext(child) : null;
  const after = kind === 'queued' ? afterLabel(card, cards) : null;

  let trailing: string | null = null;
  if (kind === 'active' && child) trailing = formatElapsed(now - (since ?? child.startedAt));
  else if (kind === 'needsYou' && child) trailing = formatRelativeTime(child.lastActivityAt, now);
  else if (kind === 'done') trailing = child ? `done ${formatRelativeTime(child.lastActivityAt, now)}` : 'done';
  else if (kind === 'failed') trailing = 'failed';
  else if (kind === 'queued') trailing = after;

  return (
    <div className="fleet-step">
      <span className="fleet-step__index">{card.number}</span>
      <div className={`fleet-card fleet-card--${kind}`}>
        <div className="fleet-card__head">
          <StateIcon kind={glyph} size={13} />
          <span className="fleet-card__name truncate">{step.step.name}</span>
          <span className="fleet-card__where truncate">{stepWhere(step.step)}</span>
          <span className="fleet__gap" />
          {trailing && <span className={`fleet-card__trailing fleet-card__trailing--${kind}`}>{trailing}</span>}
        </div>
        <div className="fleet-card__task">{step.step.task}</div>

        {kind === 'active' && activity && <div className="fleet-card__block truncate">{activity}</div>}
        {kind === 'needsYou' && card.ask === 'approval' && parked && (
          <div className="fleet-card__block truncate" title={parked.ask.summary || parked.ask.toolName}>
            {fleetAskBlock(parked.ask.toolName, askLine(parked.ask))}
          </div>
        )}
        {kind === 'needsYou' && card.ask === 'question' && <div className="fleet-card__block">Asked you a question — open the session to answer.</div>}
        {kind === 'failed' && step.error && <div className="fleet-card__failed">{step.error.message}</div>}

        {kind === 'queued' ? (
          <QueuedFoot card={card} fleet={fleet} />
        ) : (
          <div className="fleet-card__foot">
            {diff && (
              <span className="fleet-card__stats">
                <span className="fleet-card__add">{diff.added}</span>
                <span className="fleet-card__del">{diff.deleted}</span>
                <span className="fleet-card__files">{diff.files}</span>
              </span>
            )}
            {context && (
              <span className="fleet-card__stats" title="context used">
                <Meter fraction={context.fraction} width={26} className="fleet__bar" />
                <span className="fleet-card__ctx">{context.label}</span>
              </span>
            )}
            <span className="fleet__gap" />
            {kind === 'failed' && step.state === 'failed' && <DropFailed card={card} fleet={fleet} />}
            {kind === 'needsYou' && child && parked ? (
              <ChildDecision session={child} parked={parked} />
            ) : (
              child && (
                <Button size="sm" variant="ghost" onClick={() => openChild(child.id, kind === 'done' ? 'diff' : 'session')}>
                  {kind === 'done' ? 'Review' : 'Open'}
                </Button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** FR-22: the roster's own once-only Allow / Deny, on the parked ask of this card's child. */
function ChildDecision({ session, parked }: { session: SessionMeta; parked: RosterAsk }) {
  const { actions, writable, inFlight, failed, decide } = useInlineDecision(session, parked);
  return (
    <span className="fleet-card__actions">
      {failed && (
        <span className="fleet__error truncate" title={failed}>
          {failed}
        </span>
      )}
      {actions.map((action) => (
        <Button
          key={action.decision}
          size="sm"
          variant={action.allow ? 'attention' : 'secondary'}
          title={action.label}
          disabled={inFlight || !writable}
          onClick={() => decide(action.decision)}
        >
          {action.short}
        </Button>
      ))}
      <Button size="sm" variant="ghost" title="open the session" onClick={() => openChild(session.id)}>
        Open
      </Button>
    </span>
  );
}

/** A failed card's *Drop* (§7.4, §10.11): clears the step off the fleet; its child is kept. */
function DropFailed({ card, fleet }: { card: FleetCard; fleet: FleetState }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const drop = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const input = { orchestratorId: fleet.orchestratorId, stepKey: card.key };
    const res = await useOrchestratorStore
      .getState()
      .runFleetCommand(fleet.orchestratorId, () => orchestratorDropStep(input));
    setBusy(false);
    if (!res.ok) setError(res.error.message);
  };
  return (
    <>
      {error && (
        <span className="fleet__error truncate" title={error}>
          {error}
        </span>
      )}
      <Button size="sm" variant="ghost" busy={busy} onClick={() => void drop()}>
        Drop
      </Button>
    </>
  );
}

/** A queued card's foot: why it waits, *Start now* (FR-16, also while paused — §10.10) and ×. */
function QueuedFoot({ card, fleet }: { card: FleetCard; fleet: FleetState }) {
  const [pending, setPending] = useState<'start' | 'drop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const line = queuedLine(card.step, fleet);
  const input = { orchestratorId: fleet.orchestratorId, stepKey: card.key };

  const run = async (which: 'start' | 'drop') => {
    if (pending) return;
    setPending(which);
    setError(null);
    const call = which === 'start' ? () => orchestratorStartNow(input) : () => orchestratorDropStep(input);
    const res = await useOrchestratorStore.getState().runFleetCommand(fleet.orchestratorId, call);
    setPending(null);
    if (!res.ok) setError(which === 'start' ? startNowRefusal(res.error, fleet.meters) : res.error.message);
  };

  return (
    <>
      <div className="fleet-card__foot">
        <span className={`fleet-card__why fleet-card__why--${line.tone}`}>
          <Icon name="clock" size={12} />
          <span className="truncate">{line.text}</span>
        </span>
        <span className="fleet__gap" />
        <Button size="sm" variant="ghost" busy={pending === 'start'} disabled={pending !== null} onClick={() => void run('start')}>
          Start now
        </Button>
        <button
          type="button"
          className="fleet-card__drop"
          aria-label={`Drop ${card.step.step.name}`}
          title="Drop this step"
          disabled={pending !== null}
          onClick={() => void run('drop')}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      {error && <div className="fleet__error">{error}</div>}
    </>
  );
}
