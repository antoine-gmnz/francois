// cohorte-drive-control — Pause / Cancel… / Resume on a running autopilot, for
// a CLI that has them (cohorte ≥ 4.3; `state.controls`). Each click is one
// relayed `cohorte_act` — Cohorte takes these from a pipe, no confirmation PTY.
// Cancel loses the stage in flight, so it takes two clicks in place.

import { Pause, Play, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CohorteControlOp, CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionId } from '../../../contract/common';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { runControl } from './actions';
import { CANCEL_ARM_MS, clickOutcome, controlView, pendingControl, type ControlButton } from './drive-control';
import './cohorte.css';

const ICONS: Record<CohorteControlOp, typeof Pause> = { pause: Pause, resume: Play, cancel: Square };

export default function DriveControls({ root, state, sessionId }: { root: string; state: CohorteFeatureState; sessionId?: SessionId }): JSX.Element | null {
  const ticket = state.feature.ticketId;
  const key = draftKey(root, ticket);
  const rememberedPause = useCohorteStore((s) => s.pausePending[key] === true);
  const busy = useCohorteStore((s) => s.busy[key] === true);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!cancelArmed) return;
    const t = setTimeout(() => setCancelArmed(false), CANCEL_ARM_MS);
    return () => clearTimeout(t);
  }, [cancelArmed]);

  const view = controlView(state, { pending: pendingControl(state, rememberedPause), cancelArmed });
  if (!view) return null;

  const click = (b: ControlButton) => {
    if (busy) return;
    if (clickOutcome(b) === 'arm') {
      setCancelArmed(true);
      return;
    }
    setCancelArmed(false);
    setError(null);
    void runControl(root, ticket, b.op, sessionId).then(setError);
  };

  return (
    <section className="cohorte-drive-controls" aria-label={`Autopilot controls · ${ticket}`} aria-busy={busy}>
      {view.notice && <p className="cohorte-drive-controls__notice">{view.notice}</p>}
      <div className="cohorte-drive-controls__buttons">
        {view.buttons.map((b) => {
          const Icon = ICONS[b.op];
          return (
            <Button
              key={b.op}
              size="sm"
              variant={b.tier}
              className={b.armed ? 'cohorte-drive-controls__armed' : undefined}
              disabled={busy}
              onClick={() => click(b)}
            >
              <Icon size={12} aria-hidden />
              {b.label}
            </Button>
          );
        })}
      </div>
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
