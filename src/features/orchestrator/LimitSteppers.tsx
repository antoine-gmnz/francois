// The three limit steppers (*Max in parallel · Max sessions · Token budget*) — the New task
// modal's (62, FR-2) and the Fleet's mid-run Limits popover's (60, FR-27). The rules — ranges,
// the token ladder, sessions never below parallel — are orchestrator-form.ts's.

import { canStepLimit, formatTokenBudget, type LimitKey, type LimitValues } from './orchestrator-form';
import './orchestrator-form.css';

export function LimitSteppers({
  limits,
  onStep,
  disabled = false,
}: {
  limits: LimitValues;
  onStep: (key: LimitKey, dir: 1 | -1) => void;
  disabled?: boolean;
}) {
  return (
    <div className="orch-form__limits">
      <Stepper label="Max in parallel" limit="maxParallel" limits={limits} display={String(limits.maxParallel)} onStep={onStep} disabled={disabled} />
      <Stepper label="Max sessions" limit="maxSessions" limits={limits} display={String(limits.maxSessions)} onStep={onStep} disabled={disabled} />
      <Stepper label="Token budget" limit="tokenBudget" limits={limits} display={formatTokenBudget(limits.tokenBudget)} onStep={onStep} disabled={disabled} />
    </div>
  );
}

function Stepper({
  label,
  limit,
  limits,
  display,
  onStep,
  disabled,
}: {
  label: string;
  limit: LimitKey;
  limits: LimitValues;
  display: string;
  onStep: (key: LimitKey, dir: 1 | -1) => void;
  disabled: boolean;
}) {
  return (
    <div className="orch-form__limit" role="group" aria-label={label}>
      <span className="orch-form__limit-label">{label}</span>
      <div className="orch-form__stepper">
        <span className="orch-form__limit-value" aria-live="polite">
          {display}
        </span>
        <button
          type="button"
          className="orch-form__step"
          aria-label={`Decrease ${label.toLowerCase()}`}
          disabled={disabled || !canStepLimit(limits, limit, -1)}
          onClick={() => onStep(limit, -1)}
        >
          −
        </button>
        <button
          type="button"
          className="orch-form__step"
          aria-label={`Increase ${label.toLowerCase()}`}
          disabled={disabled || !canStepLimit(limits, limit, 1)}
          onClick={() => onStep(limit, 1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
