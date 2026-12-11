// cohorte-abandon — "Abandon…" on a feature with no checkpoint card carrying it.
// Person-only like every abandon: it opens the confirmation strip, where the
// user types Cohorte's own `yes`. While a drive holds the feature it offers
// "Take over…" instead, since Cohorte refuses an abandon from another process.

import { Trash2, Hand } from 'lucide-react';
import { useState } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { abandonOffer, TAKE_OVER_FIRST } from './abandon';
import { startConfirm } from './actions';
import ConfirmStrip from './ConfirmStrip';
import { actErrorMessage } from './waiting-card';
import './cohorte.css';

export interface AbandonControlProps {
  root: string;
  state: CohorteFeatureState;
  /** a WaitingCard for this feature is on screen (it mounts the strip, and may carry the move itself) */
  cardShown: boolean;
  /** mount the confirmation strip here — false where the host already mounts it (ticket summary, waiting card) */
  ownsStrip: boolean;
  /** the tickets' summary panel: no hint line, just the button */
  compact?: boolean;
}

export default function AbandonControl({ root, state, cardShown, ownsStrip, compact = false }: AbandonControlProps): JSX.Element | null {
  const ticket = state.feature.ticketId;
  const stripOpen = useCohorteStore((s) => s.confirms[root]?.ticket === ticket);
  const [error, setError] = useState<string | null>(null);
  const offer = abandonOffer(state, { cardShown });
  if (!offer) return null;

  const start = () => {
    setError(null);
    void startConfirm(root, offer === 'abandon' ? { kind: 'abandon', ticket } : { kind: 'take-over', ticket }).then((err) =>
      setError(err ? actErrorMessage(err) : null),
    );
  };
  const button = (
    <Button size="sm" variant={offer === 'abandon' ? 'danger' : 'secondary'} disabled={stripOpen} title={offer === 'take-over' ? TAKE_OVER_FIRST : undefined} onClick={start}>
      {offer === 'abandon' ? <Trash2 size={12} aria-hidden /> : <Hand size={12} aria-hidden />}
      {offer === 'abandon' ? 'Abandon…' : 'Take over…'}
    </Button>
  );
  if (compact) {
    return (
      <>
        {button}
        {error && (
          <span className="cohorte-card__error" role="alert">
            {error}
          </span>
        )}
      </>
    );
  }

  return (
    <section className="cohorte-abandon" aria-label={`Abandon ${ticket}`}>
      <p className="cohorte-abandon__hint">
        {offer === 'abandon' ? 'Stops this feature and puts the ticket back in the backlog. Its worktree and branch are kept.' : TAKE_OVER_FIRST}
      </p>
      {button}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {ownsStrip && stripOpen && <ConfirmStrip root={root} />}
    </section>
  );
}
