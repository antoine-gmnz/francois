// A running step: the last two tools it finished, the one in flight behind a caret (Figma "Live
// steps" 435:46418), then its diff, its context and Open.

import { memo } from 'react';
import { basename } from '../../lib/path';
import { liveStep, type SettledStep } from '../../lib/session-steps';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Caret } from '../../ui/Loaders';
import { activeLine, sameCardProps, type FleetCardProps } from './fleet-card-view';
import { FleetCardFrame } from './FleetCardFrame';
import { FleetCardHead } from './FleetCardHead';
import { CardContext, CardDiff } from './FleetCardWork';
import { openChild } from './open-child';
import './fleet-card-active.css';

const NONE: readonly SettledStep[] = [];

export const FleetCardActive = memo(function FleetCardActive({ card, motion }: FleetCardProps): JSX.Element {
  const { child } = card;
  const steps = useStore((s) => (child ? s.sessionSteps.get(child.id) : undefined));
  return (
    <FleetCardFrame card={card} motion={motion}>
      <FleetCardHead card={card} />
      <StepList settled={steps?.settled ?? NONE} live={activeLine(card, liveStep(steps))} />
      {child && (
        <footer className="fleet-card__foot">
          <CardDiff child={child} />
          <span className="fleet__gap" />
          <CardContext child={child} />
          <Button size="sm" variant="ghost" onClick={() => openChild(child.id)}>
            Open
          </Button>
        </footer>
      )}
    </FleetCardFrame>
  );
}, sameCardProps);

export function StepList({ settled, live }: { settled: readonly SettledStep[]; live: { verb: string; target: string } }): JSX.Element {
  return (
    <ul className="fleet-steps">
      {settled.map((step) => (
        <SettledRow key={step.blockId} step={step} />
      ))}
      <li className="fleet-steps__row fleet-steps__row--live">
        <span className="fleet-steps__verb truncate">{live.verb}</span>
        <StepTarget target={live.target} />
        <Caret className="fleet-steps__caret" />
      </li>
    </ul>
  );
}

function SettledRow({ step }: { step: SettledStep }) {
  const failed = step.result.some((chip) => chip.tone === 'error');
  return (
    <li className={failed ? 'fleet-steps__row fleet-steps__row--failed' : 'fleet-steps__row'}>
      <span className="fleet-steps__verb truncate">{step.tool}</span>
      <StepTarget target={step.target} />
      {step.result.length > 0 && <span className="fleet__gap" />}
      {step.result.map((chip) => (
        <span key={chip.tone} className={`fleet-steps__result fleet-steps__result--${chip.tone} truncate`} title={chip.title ?? chip.text}>
          {chip.text}
        </span>
      ))}
    </li>
  );
}

/** A path too long for the card loses its folders before its file name. */
function StepTarget({ target }: { target: string }) {
  if (target === '') return null;
  const leaf = basename(target);
  // A command has no file name, and a trailing separator is not part of one.
  const file = /\s/.test(target) || !target.endsWith(leaf) ? target : leaf;
  const folders = target.slice(0, target.length - file.length);
  return (
    <span className="fleet-steps__target" title={target}>
      {folders && <span className="fleet-steps__folders truncate">{folders}</span>}
      <span className="truncate">{file}</span>
    </span>
  );
}
