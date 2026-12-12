// FR-27: the three limits, raised or lowered mid-run. Seeded from the live meters (the config is
// fetched once and goes stale after the first change). A lower limit stops nothing.

import { useRef, useState } from 'react';
import type { FleetState } from '../../../contract/orchestrator';
import { orchestratorSetLimits } from '../../lib/api';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { Button } from '../../ui/Button';
import { LimitSteppers } from './LimitSteppers';
import { stepLimit, validateLimits, type LimitValues } from './orchestrator-form';
import './fleet-limits.css';

export function FleetLimits({ fleet }: { fleet: FleetState }): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, { onEscape: () => setOpen(false), onOutsideClick: () => setOpen(false), enabled: open });
  return (
    <div className="fleet__limits" ref={ref}>
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Limits
      </Button>
      {open && <LimitsPopover fleet={fleet} onDone={() => setOpen(false)} />}
    </div>
  );
}

function LimitsPopover({ fleet, onDone }: { fleet: FleetState; onDone: () => void }) {
  const live: LimitValues = { maxParallel: fleet.meters.maxParallel, maxSessions: fleet.meters.maxSessions, tokenBudget: fleet.meters.tokenBudget };
  const [limits, setLimits] = useState<LimitValues>(live);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = limits.maxParallel !== live.maxParallel || limits.maxSessions !== live.maxSessions || limits.tokenBudget !== live.tokenBudget;

  const save = async () => {
    const invalid = validateLimits(limits);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError(null);
    const res = await useOrchestratorStore
      .getState()
      .runFleetCommand(fleet.orchestratorId, () => orchestratorSetLimits({ orchestratorId: fleet.orchestratorId, limits }));
    setSaving(false);
    if (res.ok) onDone();
    else setError(res.error.message);
  };

  return (
    <div className="fleet__popover" role="dialog" aria-label="Fleet limits">
      <LimitSteppers
        limits={limits}
        disabled={saving}
        onStep={(k, d) => {
          setLimits((l) => stepLimit(l, k, d));
          setError(null);
        }}
      />
      <div className="fleet__popover-note">A lower limit never stops a session already running.</div>
      {error && <div className="fleet__error">{error}</div>}
      <div className="fleet__popover-foot">
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="secondary" busy={saving} disabled={!changed} onClick={() => void save()}>
          Apply
        </Button>
      </div>
    </div>
  );
}
