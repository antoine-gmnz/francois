// orchestrator §8 "60" — the SEAM for the Fleet pane. While no plan is pending, the orchestrator
// session's right column renders this neutral placeholder. FRAN-25 (the Fleet pane) replaces it:
// render `<FleetPane orchestratorId={…} />` with the same props from
// src/app/OrchestratorSessionView.tsx (the one call site) and delete this file.

import type { SessionId } from '../../../contract/common';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import './orchestrator-plan.css';

export interface FleetSlotProps {
  orchestratorId: SessionId;
}

export function FleetPlaceholder({ orchestratorId }: FleetSlotProps) {
  const steps = useOrchestratorStore((s) => s.fleets[orchestratorId]?.steps.length ?? 0);
  return (
    <section className="plan-pane plan-pane--empty" aria-label="Fleet">
      <header className="plan-pane__head">
        <span className="plan-pane__label">Fleet</span>
        {steps > 0 && <span className="plan-pane__count">{`${steps} step${steps === 1 ? '' : 's'}`}</span>}
      </header>
      <div className="plan-pane__placeholder">
        {steps === 0 ? 'No sessions yet — the orchestrator proposes a plan before it spawns anything.' : 'The fleet view is on its way.'}
      </div>
    </section>
  );
}
