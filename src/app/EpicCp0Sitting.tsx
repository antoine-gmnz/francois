// jira-epic-cohorte FR-38 – FR-40, brief §73b (Figma `449:50511`) — **Validated in Jira: confirm each
// ticket**: in the Conductor, in place of the plan card, once an epic's order is approved. One line
// per ticket (`confirmed` · `now` · `waits`, no green: nothing is merged), then cohorte's own strip for
// the ticket being asked — its question as cohorte prints it, an empty field, **Stop here**. Esc in
// the field stops too. Confirmed tickets stay confirmed; the others wait at CP0 on their cards.

import { Button } from '../ui/Button';
import { StateIcon } from '../ui/StateIcon';
import ConfirmStrip from '../features/cohorte/ConfirmStrip';
import { focusStrip } from '../features/cohorte/actions';
import { confirmLockLine } from '../lib/confirm-lock';
import { sittingEndLine, sittingHead, sittingRows, stopSitting } from '../lib/cp0-sitting';
import { useCp0SittingStore } from '../lib/cp0SittingStore';
import { useCohorteStore } from '../lib/cohorteStore';
import { useCp0Sitting } from './useCp0Sitting';
import '../features/orchestrator/orchestrator-plan.css';
import '../features/orchestrator/cp0-sitting.css';

export function EpicCp0Sitting({ orchestratorId }: { orchestratorId: string }): JSX.Element | null {
  const { sitting, steps, next, root, lockedBy } = useCp0Sitting(orchestratorId);
  const update = useCp0SittingStore((s) => s.update);
  const clear = useCp0SittingStore((s) => s.clear);
  // The strip stays while cohorte's answer is on screen, the refusal included (its own Close).
  const stripRoot = useCohorteStore((s) => {
    if (!sitting) return null;
    const ids = new Set(steps.filter((x) => x.requestId === sitting.requestId).map((x) => x.step.ticket?.cohorteId));
    return Object.values(s.confirms).find((c) => ids.has(c.ticket))?.root ?? null;
  });
  if (!sitting) return null;

  const rows = sittingRows(sitting, steps);
  const end = sittingEndLine(sitting, rows);
  const asking = sitting.current !== null;
  return (
    <div className="plan-card cp0-sitting" role="group" aria-label="Validated in Jira: confirm each ticket">
      <div className="plan-card__head">
        <StateIcon kind="approval" size={13} />
        <span className="plan-card__title">Validated in Jira: confirm each ticket</span>
        <span className="plan-card__gap" />
        {rows.length > 0 && <span className="plan-card__age">{sittingHead(rows)}</span>}
      </div>
      <p className="plan-card__summary">cohorte asks once per ticket. Only what you type is sent. Stop any time: the rest waits at CP0.</p>

      {rows.length > 0 && (
        <ul className="cp0-sitting__rows" aria-label="Tickets to confirm">
          {rows.map((r) => (
            <li key={r.stepKey} className={r.state === 'now' ? 'cp0-sitting__row cp0-sitting__row--now' : 'cp0-sitting__row'}>
              <span className="cp0-sitting__key">{r.key}</span>
              <span className="cp0-sitting__name truncate">{r.name}</span>
              <span className="cp0-sitting__state">{r.state}</span>
            </li>
          ))}
        </ul>
      )}

      {stripRoot !== null && (
        <div className="cp0-sitting__strip">
          <ConfirmStrip root={stripRoot} cancelLabel="Stop here" escHint="Esc stops here." />
        </div>
      )}

      {sitting.ended === null && !asking && next.kind === 'wait' && <p className="cp0-sitting__line">Filing the tickets in cohorte…</p>}
      {sitting.ended === null && lockedBy !== null && (
        <p className="cp0-sitting__line">
          {confirmLockLine(lockedBy)}{' '}
          <Button size="sm" variant="ghost" onClick={() => root !== null && focusStrip(root)}>
            Go to it
          </Button>
        </p>
      )}
      {end !== null && <p className="cp0-sitting__line">{end}</p>}

      {(sitting.ended !== null || !asking) && (
        <div className="plan-card__actions">
          <span className="plan-card__gap" />
          {sitting.ended === null ? (
            <Button variant="ghost" onClick={() => update(orchestratorId, stopSitting)}>
              Stop here
            </Button>
          ) : (
            stripRoot === null && (
              <Button variant="ghost" onClick={() => clear(orchestratorId)}>
                Close
              </Button>
            )
          )}
        </div>
      )}
    </div>
  );
}
