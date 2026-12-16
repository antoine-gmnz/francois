// The head every fleet card shares: the project's tile with the state badged on it, who runs the
// step (FRAN-56), its name, its subagents, its clock — and one line under it, the step's task
// unless the card has something better to say (a failure, a finished session's last line).

import { plannedStepProvider } from '../../lib/account-provider';
import type { FleetCard } from '../../lib/fleet-cards';
import { projectHue, projectMonogram } from '../../lib/project-tile';
import { useStore } from '../../lib/store';
import { ProjectTile } from '../../ui/ProjectTile';
import { ProviderMark } from '../../ui/ProviderMark';
import { sessionProvider } from '../../ui/provider-mark';
import { SubagentDots } from '../../ui/SubagentDots';
import { cardStateKind, cardTitle, fleetCardTime, fleetMarkLive } from './fleet-card-view';
import { useFleetNow } from './useFleetNow';

/**
 * `name` replaces the step's name (an epic's card leads with the ticket's key) and `extra` follows the
 * line, muted (`· 3 behind main`).
 */
export function FleetCardHead({ card, line, name, extra }: { card: FleetCard; line?: string; name?: string; extra?: string | null }): JSX.Element {
  const { child, kind } = card;
  const { step } = card.step;
  const agents = useStore((s) => (child ? (s.derived.get(child.id)?.runningAgentCount ?? 0) : 0));
  return (
    <header className="fleet-card__head" title={cardTitle(card)}>
      <CardTile card={card} />
      <div className="fleet-card__title">
        <div className="fleet-card__title-line">
          <CardProvider card={card} />
          <span className="fleet-card__name truncate">{name ?? step.name}</span>
          <SubagentDots count={agents} />
          <CardClock card={card} />
        </div>
        <div className={kind === 'failed' ? 'fleet-card__line' : 'fleet-card__line truncate'} title={line}>
          {line ?? step.task}
          {extra && <span className="fleet-card__extra"> {extra}</span>}
        </div>
      </div>
    </header>
  );
}

export function CardTile({ card }: { card: FleetCard }): JSX.Element {
  const { step } = card.step;
  return <ProjectTile monogram={projectMonogram(step.projectName)} hue={projectHue(step.projectId)} state={cardStateKind(card)} />;
}

export function CardProvider({ card }: { card: FleetCard }): JSX.Element {
  const { child } = card;
  const { projectId } = card.step.step;
  const provider = useStore((s) => (child ? sessionProvider(child, s.accounts) : plannedStepProvider(s.projects, s.accounts, projectId)));
  return <ProviderMark provider={provider} size={16} live={fleetMarkLive(card)} />;
}

/** Its own component: a tick of the pane's clock re-renders the figure, not the card. */
export function CardClock({ card }: { card: FleetCard }): JSX.Element {
  const now = useFleetNow();
  const childId = card.child?.id;
  const since = useStore((s) => (childId ? (card.kind === 'needsYou' ? s.waitingSince : s.runningSince).get(childId) : undefined));
  const text = fleetCardTime(card, now, since);
  // Under 400px an epic's needs-you card shows `9h`, not `waiting 9h` (brief 74f).
  return (
    <span className={`fleet-card__time fleet-card__time--${card.kind}`} data-short={text.replace(/^waiting /, '')}>
      {text}
    </span>
  );
}
