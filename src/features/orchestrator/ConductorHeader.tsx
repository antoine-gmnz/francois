// orchestrator §8 — the Conductor column's 39px header (Figma "Conductor header" 334:30945):
// CONDUCTOR, then the orchestrator's own model · effort in mono.

import type { SessionMeta } from '../../../contract/common';
import './orchestrator-plan.css';

export function ConductorHeader({ meta }: { meta: SessionMeta | null }) {
  const model = meta ? [meta.model.label, meta.effort].filter((x) => x !== undefined && x !== null && x !== '').join(' · ') : '';
  return (
    <div className="conductor-head">
      <span className="conductor-head__label">Conductor</span>
      <span className="conductor-head__gap" />
      {model !== '' && <span className="conductor-head__model">{model}</span>}
    </div>
  );
}
