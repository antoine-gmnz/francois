// orchestrator §8 "60" — what the Conductor adds while it conducts, built from the fleet steps
// rather than by rewriting transcript rows:
//   SpawnLog       under the Conductor header — one collapsed Thinking-style line (*Spawned 5
//                  sessions · 3 started …*) that opens onto the per-step table, Figma 63;
//   ConductingFoot above the composer — one violet line per blocked child that
//                  jumps to its row in the fleet (Figma 63) and the live *Watching N sessions · k of N done* (331:30923).
// Answering stays the user's: *Open* goes to the child; nothing here decides an approval (FR-22).

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import type { SessionId } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { afterLabel, conductorSummary, fleetCards, needsYouNotices, stepWhere, watchingLine, type FleetCard } from './fleet-view';
import { openChild } from './open-child';
import './fleet.css';

function useFleetCards(orchestratorId: SessionId): FleetCard[] {
  const fleet = useOrchestratorStore((s) => s.fleets[orchestratorId]);
  const sessions = useStore((s) => s.sessions);
  return useMemo(() => fleetCards(fleet, sessions), [fleet, sessions]);
}

const GLYPH: Record<FleetCard['kind'], StateKind> = {
  active: 'running',
  needsYou: 'approval',
  done: 'done',
  failed: 'failed',
  queued: 'pending',
};

export function SpawnLog({ orchestratorId }: { orchestratorId: SessionId }) {
  const cards = useFleetCards(orchestratorId);
  const since = useStore((s) => s.runningSince);
  const now = useElapsedClock(cards.length > 0, cards.some((c) => c.kind === 'active' || c.kind === 'needsYou') ? 1000 : 30_000);
  const [open, setOpen] = useState(false);
  if (cards.length === 0) return null;
  const { title, detail } = conductorSummary(cards);
  return (
    <div className={`conducting${open ? ' conducting--open' : ''}`}>
      <button
        type="button"
        className="conducting__toggle"
        aria-expanded={open}
        aria-controls="conducting-log"
        onClick={() => setOpen((o) => !o)}
      >
        <Sparkles className="conducting__icon" size={14} aria-hidden="true" />
        <span className="conducting__title">{title}</span>
        <span className="conducting__detail truncate">{detail}</span>
        {open ? (
          <ChevronDown className="conducting__chevron" size={14} aria-hidden="true" />
        ) : (
          <ChevronRight className="conducting__chevron" size={14} aria-hidden="true" />
        )}
      </button>
      {open && (
        <div id="conducting-log" className="conducting-log" aria-label="Spawned sessions">
          {cards.map((card) => {
            const { kind, child, step } = card;
            const queued = kind === 'queued';
            const after = queued ? afterLabel(card, cards) : null;
            const where = queued && after ? `${step.step.projectName} · ${after}` : stepWhere(step.step);
            let state: string = kind;
            if (kind === 'active') state = child ? formatElapsed(now - (since.get(child.id) ?? child.startedAt)) : 'starting';
            else if (kind === 'needsYou') state = child ? formatRelativeTime(child.lastActivityAt, now) : 'needs you';
            return (
              <div key={card.key} className="conducting-log__row">
                <span className="conducting-log__verb">{queued ? 'Queue' : 'Spawn'}</span>
                <span className="conducting-log__name truncate">{step.step.name}</span>
                <span className="conducting-log__where truncate">{where}</span>
                <span className="fleet__gap" />
                <StateIcon kind={kind === 'needsYou' && card.ask === 'question' ? 'question' : GLYPH[kind]} size={12} />
                <span className={`conducting-log__state conducting-log__state--${kind}`}>{state}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The notice's target: the child's row in the Fleet pane when it is on screen, else the session itself. */
function jumpToChild(sessionId: SessionId) {
  const row = document.getElementById(`fleet-row-${sessionId}`);
  if (!row) return openChild(sessionId);
  row.scrollIntoView({ block: 'nearest' });
  row.querySelector<HTMLElement>('.fleet-row__toggle')?.focus();
}

export function ConductingFoot({ orchestratorId }: { orchestratorId: SessionId }) {
  const cards = useFleetCards(orchestratorId);
  const watching = watchingLine(cards);
  if (watching === null) return null;
  const notices = needsYouNotices(cards);
  const live = cards.some((c) => c.kind === 'active' || c.kind === 'needsYou');
  return (
    <div className="conducting-foot">
      {notices.map((n) => (
        <button
          key={n.sessionId}
          type="button"
          className="conducting-notice"
          title={n.ask === 'approval' ? 'Answer its approval in the fleet' : 'Answer its question in the fleet'}
          onClick={() => jumpToChild(n.sessionId)}
        >
          <StateIcon kind={n.ask} size={13} />
          <span className="conducting-notice__text truncate">{`${n.name} needs you`}</span>
          <span className="conducting-notice__hint truncate">answer it in the fleet →</span>
        </button>
      ))}
      <div className="conducting-watching" aria-live="polite">
        <StateIcon kind={live ? 'running' : 'done'} size={14} />
        {watching}
      </div>
    </div>
  );
}
