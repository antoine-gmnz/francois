// The limit stepper box (frame 62 "Sessions it spawns", and the Tokens popover):
// a label, a mono value and − / + buttons. Shared by the New orchestrator form.

import { Minus, Plus } from 'lucide-react';
import './orchestrator.css';

export function LimitStepper({ label, value, onStep }: { label: string; value: string; onStep: (direction: 1 | -1) => void }) {
  return (
    <div className="orch-stepper" role="group" aria-label={label}>
      <span className="orch-stepper__label">{label}</span>
      <div className="orch-stepper__row">
        <span className="orch-stepper__value">{value}</span>
        <span className="app-flex-spacer" />
        <button type="button" className="orch-stepper__btn" aria-label={`Decrease ${label.toLowerCase()}`} onClick={() => onStep(-1)}>
          <Minus size={11} aria-hidden />
        </button>
        <button type="button" className="orch-stepper__btn" aria-label={`Increase ${label.toLowerCase()}`} onClick={() => onStep(1)}>
          <Plus size={11} aria-hidden />
        </button>
      </div>
    </div>
  );
}
