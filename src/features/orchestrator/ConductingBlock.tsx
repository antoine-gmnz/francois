// orchestrator §8 "60" — what the Conductor adds while it conducts, built from the fleet steps
// rather than by rewriting transcript rows:
//   SpawnLog       under the Conductor header — one compact row per step (*Spawn <name>
//                  <project · branch>* + its state), Figma "Spawn group" 331:30862;
//   ConductingFoot above the composer — an inline violet *<child> needs you · Open* per blocked
//                  child (331:30913) and the live *Watching N sessions · k of N done* (331:30923).
// Answering stays the user's: *Open* goes to the child; nothing here decides an approval (FR-22).

import { useMemo } from 'react';
import type { SessionId } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { afterLabel, fleetCards, needsYouNotices, stepWhere, watchingLine, type FleetCard } from './fleet-view';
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
  if (cards.length === 0) return null;
  return (
    <div className="conducting-log" aria-label="Spawned sessions">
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
  );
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
        <div key={n.sessionId} className="conducting-notice">
          <StateIcon kind={n.ask} size={13} />
          <span className="conducting-notice__text truncate">{`${n.name} needs you`}</span>
          <span className="fleet__gap" />
          <Button size="sm" variant="ghost" title={n.ask === 'approval' ? 'Open it to answer its approval' : 'Open it to answer its question'} onClick={() => openChild(n.sessionId)}>
            Open
          </Button>
        </div>
      ))}
      <div className="conducting-watching" aria-live="polite">
        <StateIcon kind={live ? 'running' : 'done'} size={14} />
        {watching}
      </div>
    </div>
  );
}
