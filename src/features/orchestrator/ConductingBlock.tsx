// orchestrator §8 "60" / FRAN-56 — what the Conductor adds while it conducts, built from the
// fleet steps rather than by rewriting transcript rows: ONE step thread (FRAN-45's spine + dot
// rows, `.toolrail`/`.toolrow` from conversation.css, which the Conductor's own ConversationView
// always loads) above the composer, so the column reads as a T1 transcript:
//   Spawned N sessions   — the expandable step; it opens onto the per-step table (Figma 63);
//   <child> needs you    — one violet (--state-attention) step per blocked child, jumping to its
//                          card in the fleet;
//   Watching N sessions  — the live step (cyan dot + sweep) while any child runs (331:30923).
// Answering stays the user's: the notice goes to the child; nothing here decides an approval (FR-22).

import { useMemo, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import { formatElapsed } from '../../../contract/conversation-view';
import { formatRelativeTime } from '../../../contract/fleet-board';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { StateIcon } from '../../ui/StateIcon';
import { fleetCards, findFleetCard, type FleetCard } from '../../lib/fleet-cards';
import { cardStateKind } from './fleet-card-view';
import { afterLabel, conductorSummary, needsYouNotices, stepWhere, watchingLine } from './fleet-view';
import { openChild } from './open-child';
import { useCohorteRoots } from './useTicketFeature';
import './fleet.css';
import './conducting-thread.css';

function useFleetCards(orchestratorId: SessionId): FleetCard[] {
  const fleet = useOrchestratorStore((s) => s.fleets[orchestratorId]);
  const sessions = useStore((s) => s.sessions);
  const roots = useCohorteRoots();
  return useMemo(() => fleetCards(fleet, sessions, roots), [fleet, sessions, roots]);
}

/** The per-step table under an open *Spawned* step. */
function SpawnRows({ cards }: { cards: FleetCard[] }) {
  const since = useStore((s) => s.runningSince);
  const now = useElapsedClock(true, cards.some((c) => c.kind === 'active' || c.kind === 'needsYou') ? 1000 : 30_000);
  return (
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
            <StateIcon kind={cardStateKind(card)} size={12} />
            <span className={`conducting-log__state conducting-log__state--${kind}`}>{state}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The notice's target: the child's card in the Fleet beside it when it is on screen, else the session itself. */
function jumpToChild(from: HTMLElement, stepKey: string, sessionId: SessionId) {
  const card = findFleetCard(from.closest('.orch-session'), stepKey);
  // A narrow pane hides the Fleet (orchestrator-session.css): its card exists, but has no box.
  if (!card || card.getClientRects().length === 0) return openChild(sessionId);
  card.scrollIntoView({ block: 'nearest' });
  card.focus({ preventScroll: true });
}

export function ConductingThread({ orchestratorId, showSpawn }: { orchestratorId: SessionId; showSpawn: boolean }) {
  const cards = useFleetCards(orchestratorId);
  const [open, setOpen] = useState(false);
  const watching = watchingLine(cards);
  if (watching === null) return null;
  const notices = needsYouNotices(cards);
  const live = cards.some((c) => c.kind === 'active' || c.kind === 'needsYou');
  const { title, detail } = conductorSummary(cards);
  const spawnOpen = showSpawn && open;
  return (
    <div className="conduct-thread">
      <div className="toolrail">
        {showSpawn && (
          <>
            <button
              type="button"
              className={'toolrow toolrow--expandable conduct-row' + (spawnOpen ? ' toolrow--open' : '')}
              aria-expanded={spawnOpen}
              aria-controls="conducting-log"
              onClick={() => setOpen((o) => !o)}
            >
              <span className="toolrow__dot" aria-hidden="true" />
              <span className="toolrow__name">{title}</span>
              <span className="toolrow__target conduct-row__detail">{detail}</span>
              <span className="toolrow__caret" aria-hidden="true">
                ▸
              </span>
            </button>
            {spawnOpen && <SpawnRows cards={cards} />}
          </>
        )}
        {notices.map((n) => (
          <button
            key={n.sessionId}
            type="button"
            className="toolrow toolrow--expandable conduct-row conduct-row--attention"
            title={n.ask === 'approval' ? 'Answer its approval in the fleet' : 'Answer its question in the fleet'}
            onClick={(e) => jumpToChild(e.currentTarget, n.stepKey, n.sessionId)}
          >
            <span className="toolrow__dot" aria-hidden="true" />
            <span className="toolrow__name">{`${n.name} needs you`}</span>
            <span className="toolrow__target conduct-row__detail">answer it in the fleet →</span>
          </button>
        ))}
        <div className={'toolrow conduct-row' + (live ? ' toolrow--live' : '')} aria-live="polite">
          <span className="toolrow__dot" aria-hidden="true" />
          <span className="toolrow__name">{watching}</span>
        </div>
      </div>
    </div>
  );
}
