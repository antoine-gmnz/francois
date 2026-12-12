// The head every fleet card shares: the project's tile with the state badged on it, who runs the
// step (FRAN-56), its name, its subagents, its clock — and one line under it, the step's task
// unless the card has something better to say (a failure, a finished session's last line).

import { plannedStepProvider } from '../../lib/account-provider';
import type { FleetCard } from '../../lib/fleet-cards';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { projectHue, projectMonogram } from '../../lib/project-tile';
import { useStore } from '../../lib/store';
import { ProjectTile } from '../../ui/ProjectTile';
import { ProviderMark } from '../../ui/ProviderMark';
import { sessionProvider } from '../../ui/provider-mark';
import { SubagentDots } from '../../ui/SubagentDots';
import { cardStateKind, fleetCardTick, fleetCardTime, fleetMarkLive } from './fleet-card-view';
import { stepWhere } from './fleet-view';

export function FleetCardHead({ card, line }: { card: FleetCard; line?: string }): JSX.Element {
  const { child, kind } = card;
  const { step } = card.step;
  const provider = useStore((s) => (child ? sessionProvider(child, s.accounts) : plannedStepProvider(s.projects, s.accounts, step.projectId)));
  const agents = useStore((s) => (child ? (s.derived.get(child.id)?.runningAgentCount ?? 0) : 0));
  return (
    <header className="fleet-card__head" title={`${step.name} · ${stepWhere(step)}\n${step.task}`}>
      <ProjectTile monogram={projectMonogram(step.projectName)} hue={projectHue(step.projectId)} state={cardStateKind(card)} />
      <div className="fleet-card__title">
        <div className="fleet-card__title-line">
          <ProviderMark provider={provider} size={16} live={fleetMarkLive(card)} />
          <span className="fleet-card__name truncate">{step.name}</span>
          <SubagentDots count={agents} />
          <CardClock card={card} />
        </div>
        <div className={kind === 'failed' ? 'fleet-card__line' : 'fleet-card__line truncate'} title={line}>
          {line ?? step.task}
        </div>
      </div>
    </header>
  );
}

/** Its own component, and its own interval: a tick re-renders the figure, not the card. */
function CardClock({ card }: { card: FleetCard }) {
  const tick = fleetCardTick(card);
  const now = useElapsedClock(tick !== null, tick ?? undefined);
  const childId = card.child?.id;
  const since = useStore((s) => (childId ? s.runningSince.get(childId) : undefined));
  return <span className={`fleet-card__time fleet-card__time--${card.kind}`}>{fleetCardTime(card, now, since)}</span>;
}
