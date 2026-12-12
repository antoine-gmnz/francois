// The finished steps of a large plan on one line (Figma 60d "Done fold" 439:46659): how many, which
// ones, what they changed in all. A click unfolds their cards under it. The total reads the same
// figures as the cards do, so it moves with them.


import type { FleetCard } from '../../lib/fleet-cards';
import { useStore } from '../../lib/store';
import { formatLineCount } from '../../ui/diff-stat';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { diffTotal } from './fleet-large';
import '../../ui/diff-stat.css';
import './fleet-done.css';

export interface FleetDoneFoldProps {
  cards: readonly FleetCard[];
  open: boolean;
  onToggle: () => void;
  /** The DOM id of what it unfolds. */
  controls: string;
  /** One of its steps has just finished. */
  landed?: boolean;
}

export function FleetDoneFold({ cards, open, onToggle, controls, landed = false }: FleetDoneFoldProps): JSX.Element {
  const names = cards.map((c) => c.step.step.name).join(' · ');
  return (
    <button type="button" className={`fleet-done${open ? ' fleet-done--open' : ''}${landed ? ' fleet-card--in-done' : ''}`} aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}>
      <StateIcon kind="done" size={14} />
      <span className="fleet-done__count">{cards.length} done</span>
      <span className="fleet-done__names truncate" title={names}>
        {names}
      </span>
      <DoneTotal cards={cards} />
      <Icon name="chevron-right" size={12} className="fleet-done__chevron" />
    </button>
  );
}

function DoneTotal({ cards }: { cards: readonly FleetCard[] }) {
  // One primitive each: a session's diff re-renders this line only when the sum moves.
  const added = useStore((s) => diffTotal(cards, s.derived)?.added);
  const deleted = useStore((s) => diffTotal(cards, s.derived)?.deleted);
  if (added === undefined || deleted === undefined) return null;
  return (
    <span className="fleet-done__total" title={`+${added} −${deleted}, uncommitted`}>
      <span className="diff-stat__add">+{formatLineCount(added)}</span>
      <span className="diff-stat__del">−{formatLineCount(deleted)}</span>
    </span>
  );
}
