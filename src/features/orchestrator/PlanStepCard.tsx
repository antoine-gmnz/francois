// orchestrator §8 "61" — one dashed draft card of the PROPOSED PLAN pane (Figma "Step 5" 334:31432):
// index, circle, name, `after i · j`, task, chips *Project · ⑂ branch · Model*. Read-only until
// *Edit plan*; then the pencil opens the step's fields inline and × drops it. Dragging and the
// keyboard moves (Alt+↑/↓, ⌫) are the pane's — it owns the order.

import { forwardRef, useState, type ForwardedRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { PlanStep } from '../../../contract/orchestrator';
import type { PermissionMode, ProjectId } from '../../../contract/common';
import { plannedStepProvider } from '../../lib/account-provider';
import { useStore } from '../../lib/store';
import { Icon } from '../../ui/Icon';
import { ProviderMark } from '../../ui/ProviderMark';
import { IconButton } from '../../ui/IconButton';
import { StateIcon } from '../../ui/StateIcon';
import { CHILD_PERMISSION_OPTIONS } from './orchestrator-form';
import { afterLabel, type PlanError, type StepPatch } from './plan-draft';
import { expectedIdOf } from './ticket-plan';

export interface PlanStepCardProps {
  index: number; // 0-based
  step: PlanStep;
  editing: boolean;
  /** A Save is in flight: every field and control is disabled (the draft is frozen). */
  locked?: boolean;
  error?: PlanError;
  /** Scope projects the step may move to. */
  projects: readonly { id: ProjectId; name: string }[];
  /** Known models, for the model field's suggestions. */
  models: readonly { id: string; label: string }[];
  dragging?: boolean;
  dropBefore?: boolean;
  dropAfter?: boolean;
  onEdit: (patch: StepPatch) => void;
  onDrop: () => void;
  /** A ticket step's `after` (jira-epic-cohorte FR-37); the pane keeps it to earlier steps. */
  onSetAfter?: (after: number[]) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (e: PointerEvent<HTMLDivElement>) => void;
}

function cardClass(p: PlanStepCardProps, open: boolean): string {
  const parts = ['plan-step__card'];
  if (p.editing) parts.push('plan-step__card--editable');
  if (open) parts.push('plan-step__card--open');
  if (p.error) parts.push('plan-step__card--error');
  if (p.dragging) parts.push('plan-step__card--dragging');
  if (p.dropBefore) parts.push('plan-step__card--drop-before');
  if (p.dropAfter) parts.push('plan-step__card--drop-after');
  return parts.join(' ');
}

const PERMISSION_CHOICES: { value: PermissionMode; label: string }[] = CHILD_PERMISSION_OPTIONS;

export const PlanStepCard = forwardRef<HTMLDivElement, PlanStepCardProps>(function PlanStepCard(props, ref) {
  const { index, step, editing, error, projects, models, onEdit, onDrop } = props;
  const provider = useStore((s) => plannedStepProvider(s.projects, s.accounts, step.projectId));
  const locked = props.locked === true;
  const [open, setOpen] = useState(false);
  const fieldsOpen = editing && open;
  const after = afterLabel(step.after);
  const modelListId = `plan-models-${index}`;
  // A project that left the scope list still shows as an option, so the select never lies.
  if (step.ticket) return <TicketStepCard {...props} cardRef={ref} open={open} setOpen={setOpen} />;
  const projectChoices = projects.some((p) => p.id === step.projectId)
    ? projects
    : [{ id: step.projectId, name: step.projectName }, ...projects];

  return (
    <div className="plan-step">
      <span className="plan-step__index">{index + 1}</span>
      <div
        ref={ref}
        className={cardClass(props, fieldsOpen)}
        tabIndex={editing ? 0 : -1}
        aria-label={`Step ${index + 1}: ${step.name}`}
        onKeyDown={props.onKeyDown}
        onPointerDown={props.onPointerDown}
        onPointerMove={props.onPointerMove}
        onPointerUp={props.onPointerUp}
        onPointerCancel={props.onPointerUp}
      >
        <div className="plan-step__head">
          <StateIcon kind="pending" size={13} />
          <span className="plan-step__name">{step.name}</span>
          {after !== null && <span className="plan-step__after">{after}</span>}
          <span className="plan-step__gap" />
          {editing && (
            <>
              <IconButton size={24} on={open} title={open ? 'Close the step’s fields' : 'Edit this step'} onClick={() => setOpen((v) => !v)}>
                <Icon name="edit" size={13} />
              </IconButton>
              <IconButton size={24} title="Drop this step · ⌫" disabled={locked} onClick={onDrop}>
                <Icon name="x" size={13} />
              </IconButton>
            </>
          )}
        </div>

        {fieldsOpen ? (
          <div className="plan-step__fields">
            <label className="plan-field">
              <span className="plan-field__label">Name</span>
              <input className="plan-field__input" disabled={locked} value={step.name} onChange={(e) => onEdit({ name: e.target.value })} />
            </label>
            <label className="plan-field plan-field--wide">
              <span className="plan-field__label">Task</span>
              <textarea className="plan-field__input plan-field__input--task" disabled={locked} value={step.task} onChange={(e) => onEdit({ task: e.target.value })} />
            </label>
            <label className="plan-field">
              <span className="plan-field__label">Project</span>
              <select
                className="plan-field__input"
                disabled={locked}
                value={step.projectId}
                onChange={(e) => {
                  const p = projectChoices.find((x) => x.id === e.target.value);
                  if (p) onEdit({ projectId: p.id, projectName: p.name });
                }}
              >
                {projectChoices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="plan-field">
              <span className="plan-field__label">Model</span>
              <input
                className="plan-field__input plan-field__input--mono"
                disabled={locked}
                list={modelListId}
                value={step.modelId}
                onChange={(e) => {
                  const id = e.target.value;
                  onEdit({ modelId: id, modelLabel: models.find((m) => m.id === id)?.label ?? id });
                }}
              />
              <datalist id={modelListId}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="plan-field">
              <span className="plan-field__label">Permissions</span>
              <select
                className="plan-field__input"
                disabled={locked}
                value={step.permissionMode}
                onChange={(e) => onEdit({ permissionMode: e.target.value as PermissionMode })}
              >
                {PERMISSION_CHOICES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="plan-field">
              <span className="plan-field__label">Where</span>
              <select
                className="plan-field__input"
                disabled={locked}
                value={step.worktree ? 'worktree' : 'checkout'}
                onChange={(e) => onEdit({ worktree: e.target.value === 'worktree' })}
              >
                <option value="worktree">own worktree</option>
                <option value="checkout">project checkout</option>
              </select>
            </label>
            {step.worktree && (
              <>
                <label className="plan-field">
                  <span className="plan-field__label">Branch</span>
                  <input
                    className="plan-field__input plan-field__input--mono"
                disabled={locked}
                    value={step.branch ?? ''}
                    placeholder="default: orch/…"
                    onChange={(e) => onEdit({ branch: e.target.value })}
                  />
                </label>
                <label className="plan-field">
                  <span className="plan-field__label">Base</span>
                  <input
                    className="plan-field__input plan-field__input--mono"
                disabled={locked}
                    value={step.baseRef ?? ''}
                    placeholder="project default"
                    onChange={(e) => onEdit({ baseRef: e.target.value })}
                  />
                </label>
              </>
            )}
          </div>
        ) : (
          <>
            <p className="plan-step__task">{step.task === '' ? <span className="plan-step__empty">No task yet</span> : step.task}</p>
            <div className="plan-chips">
              <span className="plan-chip">
                <span className="plan-chip__label">Project</span>
                <span className="plan-chip__value">{step.projectName}</span>
              </span>
              <span className="plan-chip" title={step.worktree ? `off ${step.baseRef ?? 'the project default'}` : undefined}>
                {step.worktree ? (
                  <>
                    <Icon name="branch" size={11} className="plan-chip__icon" />
                    <span className="plan-chip__value plan-chip__value--mono">{step.branch ?? 'default branch'}</span>
                  </>
                ) : (
                  <span className="plan-chip__value">project checkout</span>
                )}
              </span>
              <span className="plan-chip">
                <span className="plan-chip__label">Model</span>
                {/* FRAN-56: the provider this step will run on, beside its model. */}
                <ProviderMark provider={provider} size={12} />
                <span className="plan-chip__value">{step.modelLabel || step.modelId}</span>
              </span>
            </div>
          </>
        )}

        {error && (
          <div className="plan-step__error" role="alert">
            {error.field !== undefined && <span className="plan-step__error-field">{error.field}</span>}
            {error.message}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * jira-epic-cohorte FR-37, brief §73 — a ticket step: `KEY · short-name`, `after n`, the ticket's
 * summary and the agent's reason, chips *Project · expected cohorte id · Type*. No branch and no
 * base: cohorte names them once it takes the ticket. *Edit order* renames it and sets its `after`.
 */
function TicketStepCard(
  props: PlanStepCardProps & { cardRef: ForwardedRef<HTMLDivElement>; open: boolean; setOpen: (fn: (v: boolean) => boolean) => void },
): JSX.Element {
  const { index, step, editing, error, onEdit, onDrop, onSetAfter, open, setOpen } = props;
  const ticket = step.ticket!;
  const locked = props.locked === true;
  const fieldsOpen = editing && open;
  const after = afterLabel(step.after);
  const expected = expectedIdOf(step);
  const toggleAfter = (n: number) => onSetAfter?.(step.after.includes(n) ? step.after.filter((a) => a !== n) : [...step.after, n]);
  return (
    <div className="plan-step">
      <span className="plan-step__index">{index + 1}</span>
      <div
        ref={props.cardRef}
        className={cardClass(props, fieldsOpen)}
        tabIndex={editing ? 0 : -1}
        aria-label={`Step ${index + 1}: ${ticket.ref.key} · ${step.name}`}
        onKeyDown={props.onKeyDown}
        onPointerDown={props.onPointerDown}
        onPointerMove={props.onPointerMove}
        onPointerUp={props.onPointerUp}
        onPointerCancel={props.onPointerUp}
      >
        <div className="plan-step__head">
          <StateIcon kind="pending" size={13} />
          <span className="plan-step__name">
            {ticket.ref.key} · {step.name}
          </span>
          {after !== null && <span className="plan-step__after">{after}</span>}
          <span className="plan-step__gap" />
          {editing && (
            <>
              <IconButton size={24} on={open} title={open ? 'Close the step’s fields' : 'Rename it, or change what it waits for'} onClick={() => setOpen((v) => !v)}>
                <Icon name="edit" size={13} />
              </IconButton>
              <IconButton size={24} title="Drop this ticket from the order · ⌫" disabled={locked} onClick={onDrop}>
                <Icon name="x" size={13} />
              </IconButton>
            </>
          )}
        </div>

        <p className="plan-step__task">
          {ticket.ref.summary}
          {step.task !== '' && <span className="plan-step__why"> {step.task}</span>}
        </p>

        {fieldsOpen && (
          <div className="plan-step__fields">
            <label className="plan-field">
              <span className="plan-field__label">Short name</span>
              <input className="plan-field__input plan-field__input--mono" disabled={locked} value={step.name} onChange={(e) => onEdit({ name: e.target.value })} />
            </label>
            <label className="plan-field plan-field--wide">
              <span className="plan-field__label">Why here — shown to you, never sent to cohorte</span>
              <textarea className="plan-field__input plan-field__input--task" disabled={locked} value={step.task} onChange={(e) => onEdit({ task: e.target.value })} />
            </label>
            <div className="plan-field plan-field--wide" role="group" aria-label="Starts once these are merged">
              <span className="plan-field__label">After — starts once these are merged</span>
              {index === 0 ? (
                <span className="plan-step__empty">The first ticket waits for nothing.</span>
              ) : (
                <div className="plan-step__after-picks">
                  {Array.from({ length: index }, (_, k) => k + 1).map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={step.after.includes(n) ? 'plan-step__after-pick plan-step__after-pick--on' : 'plan-step__after-pick'}
                      aria-pressed={step.after.includes(n)}
                      disabled={locked}
                      onClick={() => toggleAfter(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="plan-chips">
          <span className="plan-chip">
            <span className="plan-chip__label">Project</span>
            <span className="plan-chip__value">{step.projectName}</span>
          </span>
          {expected !== null && (
            <span className="plan-chip" title="The id cohorte is expected to give it. The branch shows once cohorte takes it.">
              <span className="plan-chip__value plan-chip__value--mono">{expected}</span>
            </span>
          )}
          <span className="plan-chip">
            <span className="plan-chip__label">Type</span>
            <span className="plan-chip__value">{ticket.ref.type}</span>
          </span>
        </div>

        {error && (
          <div className="plan-step__error" role="alert">
            {error.field !== undefined && <span className="plan-step__error-field">{error.field}</span>}
            {error.message}
          </div>
        )}
      </div>
    </div>
  );
}
