// The figures at the foot of a fleet card: what the child's working tree carries, and how full its
// context is. Both read the child's own entry in the stores, never the fleet.

import type { SessionMeta } from '../../../contract/common';
import { useStore } from '../../lib/store';
import { workLine } from '../../ui/diff-stat';
import { DiffStat } from '../../ui/DiffStat';
import { Meter } from '../../ui/Meter';
import { fleetContext } from './fleet-view';

/** Nothing while the tree is unknown; the `clean` words once it is known to be. */
export function CardDiff({ child, clean = 'no changes yet' }: { child: SessionMeta; clean?: string }): JSX.Element | null {
  const derived = useStore((s) => s.derived.get(child.id));
  const work = workLine(derived);
  if (work) return <DiffStat work={work} />;
  return derived?.fileCount === 0 ? <span className="fleet-card__note truncate">{clean}</span> : null;
}

export function CardContext({ child }: { child: SessionMeta }): JSX.Element | null {
  const context = fleetContext(child);
  if (!context) return null;
  return (
    <span className="fleet-card__context" title={`${context.label} tokens of context`}>
      <Meter fraction={context.fraction} width={26} className="fleet__bar" />
      {context.label}
    </span>
  );
}
