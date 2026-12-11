// orchestrator §8 "60" — the Fleet pane (Figma 330:31057, light 335:31569): the meter strip, then
// one calm row per fleet step in plan order. The words and the card kinds are fleet-view.ts's; the
// child's live lines (tool in flight, diff, context, the parked ask) come from the sessions store,
// each card selecting only its own child so one child's stream re-renders one card.
//
// A child's approval is answered here through useInlineDecision — the same path, and the same
// once-only decisions, as the roster's NEEDS YOU card (FR-22). Nothing here merges anything.

import { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { orchestratorDropStep, orchestratorSetLimits, orchestratorStartNow } from '../../lib/api';
import { plannedStepProvider } from '../../lib/account-provider';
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
import { ProviderMark } from '../../ui/ProviderMark';
import { sessionProvider } from '../../ui/provider-mark';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import {
  fleetAskBlock,
  fleetAskPreview,
  fleetCountItems,
  fleetCounts,
  fleetMetaLine,
  fleetRowOpen,
  fleetRowPreview,
  fleetRowTime,
  parallelMeter,
  queuedLine,
  startNowRefusal,
  fleetMarkLive,
  type FleetCountKey,
} from './fleet-view';
import { fleetCards, tokenMeter, type FleetCard } from '../../lib/fleet-cards';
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
  // Rows the user opened (or closed again); needs-you rows are open whatever this says.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <section className={compact ? 'fleet fleet--compact' : 'fleet'} aria-label="Fleet">
      {fleet && <FleetStrip fleet={fleet} cards={cards} compact={compact} />}
      <div className="fleet__list">
        {cards.length === 0 ? (
          <div className="fleet__empty">No sessions yet — the orchestrator will propose a plan.</div>
        ) : (
          fleet && (
            <div className="fleet-rows">
              {cards.map((card) => (
                <FleetRow key={card.key} card={card} fleet={fleet} now={now} open={fleetRowOpen(card, toggled)} onToggle={() => toggle(card.key)} />
              ))}
            </div>
          )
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

// ---------- one row (Figma 63 "Conducting — calm") ----------
// A collapsed row is one line; opening it shows the trail the Thinking block shows — a 1px rule and
// the child's last line — then the meta line and the actions. A child that needs you is forced open.

const GLYPH: Record<FleetCard['kind'], StateKind> = {
  active: 'running',
  needsYou: 'approval',
  done: 'done',
  failed: 'failed',
  queued: 'pending',
};

type StepCommand = 'start' | 'drop';

function FleetRow({ card, fleet, now, open, onToggle }: { card: FleetCard; fleet: FleetState; now: number; open: boolean; onToggle: () => void }) {
  const { step, kind, child } = card;
  const childId = child?.id ?? '';
  const derived = useStore((s) => (childId ? s.derived.get(childId) : undefined));
  const activity = useStore((s) => (childId && kind === 'active' ? s.sessionActivity.get(childId) : undefined));
  const since = useStore((s) => (childId && kind !== 'queued' ? s.runningSince.get(childId) : undefined));
  const parked = useStore((s) => (childId && card.ask === 'approval' ? s.pendingAsk.get(childId) : undefined));
  const provider = useStore((s) =>
    child ? sessionProvider(child, s.accounts) : plannedStepProvider(s.projects, s.accounts, step.step.projectId),
  );
  const [pending, setPending] = useState<StepCommand | null>(null);
  const [error, setError] = useState<string | null>(null);

  const glyph = kind === 'needsYou' && card.ask === 'question' ? 'question' : GLYPH[kind];
  const line = parked ? askLine(parked.ask) : null;
  const queued = kind === 'queued' ? queuedLine(step, fleet) : null;
  const preview = fleetRowPreview(card, { activity, ask: line ? fleetAskPreview(line) : undefined, queued: queued?.text });
  const meta = fleetMetaLine(derived, child);

  const run = async (which: StepCommand) => {
    if (pending) return;
    setPending(which);
    setError(null);
    const input = { orchestratorId: fleet.orchestratorId, stepKey: card.key };
    const call = which === 'start' ? () => orchestratorStartNow(input) : () => orchestratorDropStep(input);
    const res = await useOrchestratorStore.getState().runFleetCommand(fleet.orchestratorId, call);
    setPending(null);
    if (!res.ok) setError(which === 'start' ? startNowRefusal(res.error, fleet.meters) : res.error.message);
  };

  const bodyId = `fleet-row-body-${card.key}`;
  return (
    <div className={`fleet-row fleet-row--${kind}${open ? ' fleet-row--open' : ''}`} id={childId ? `fleet-row-${childId}` : undefined}>
      <div className="fleet-row__head" onClick={onToggle}>
        <button type="button" className="fleet-row__toggle" aria-expanded={open} aria-controls={bodyId}>
          <StateIcon kind={glyph} size={13} />
          {/* FRAN-56: which provider runs this child — alive while it writes (TC-8). */}
          <ProviderMark provider={provider} size={16} live={fleetMarkLive(card)} />
          <span className="fleet-row__name truncate">{step.step.name}</span>
          <span className="fleet-row__where truncate">{step.step.projectName}</span>
          <span className="fleet-row__preview">{open ? '' : preview}</span>
        </button>
        {kind === 'queued' && (
          <button
            type="button"
            className="fleet-row__action"
            disabled={pending !== null}
            onClick={(e) => {
              e.stopPropagation();
              void run('start');
            }}
          >
            Start now
          </button>
        )}
        <span className={`fleet-row__time fleet-row__time--${kind}`}>{fleetRowTime(card, now, since)}</span>
        {open ? <ChevronDown className="fleet-row__chevron" size={14} aria-hidden="true" /> : <ChevronRight className="fleet-row__chevron" size={14} aria-hidden="true" />}
      </div>
      {error && <div className="fleet__error fleet-row__error">{error}</div>}
      {open && (
        <div id={bodyId} className="fleet-row__body">
          {kind === 'needsYou' && card.ask === 'approval' && parked && child ? (
            <div className="fleet-row__ask">
              <div className="fleet-row__cmd truncate" title={parked.ask.summary || parked.ask.toolName}>
                {fleetAskBlock(parked.ask.toolName, askLine(parked.ask))}
              </div>
              <ChildDecision session={child} parked={parked} />
            </div>
          ) : (
            preview && <div className="fleet-row__trail">{preview}</div>
          )}
          <div className="fleet-row__foot">
            {meta && <span className="fleet-row__meta">{meta}</span>}
            <span className="fleet__gap" />
            {kind === 'failed' && step.state === 'failed' && (
              <Button size="sm" variant="ghost" busy={pending === 'drop'} onClick={() => void run('drop')}>
                Drop
              </Button>
            )}
            {kind === 'queued' && (
              <button type="button" className="fleet-row__drop" aria-label={`Drop ${step.step.name}`} title="Drop this step" disabled={pending !== null} onClick={() => void run('drop')}>
                <Icon name="x" size={12} />
              </button>
            )}
            {child && !(kind === 'needsYou' && parked) && (
              <Button size="sm" variant="ghost" onClick={() => openChild(child.id, kind === 'done' ? 'diff' : 'session')}>
                {kind === 'done' ? 'Review' : 'Open'}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** FR-22: the roster's own once-only Allow / Deny, on the parked ask of this row's child. */
function ChildDecision({ session, parked }: { session: SessionMeta; parked: RosterAsk }) {
  const { actions, writable, inFlight, failed, decide } = useInlineDecision(session, parked);
  return (
    <span className="fleet-row__actions">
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
