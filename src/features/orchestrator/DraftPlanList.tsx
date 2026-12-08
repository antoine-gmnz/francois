// orchestrator-session FR-9 / frame 61 — the proposed plan as editable draft
// cards: ✎ turns a card into inline inputs (name, brief, project, branch, model,
// depends-on), ✕ or ⌫ on the focused card drops it, drag reorders, Enter edits,
// and the list ends with "Add a session to the plan". Every edit stays local
// (useDraftPlan) until Approve.

import { GitBranch, Pencil, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { OrchestratorConfig } from '../../../contract/orchestrator-session';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { StateIcon } from '../../ui/StateIcon';
import type { DraftStep } from './orchestrator';
import type { DraftPlan } from './useDraftPlan';

export function DraftPlanList({ config, draft }: { config: OrchestratorConfig; draft: DraftPlan }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const projects = useStore((s) => s.projects);
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;

  // "Edit plan" focuses the first card.
  useEffect(() => {
    if (draft.editRequest === 0) return;
    listRef.current?.querySelector<HTMLElement>('.orch-card')?.focus();
  }, [draft.editRequest]);

  const onCardKey = (e: KeyboardEvent<HTMLDivElement>, step: DraftStep, index: number) => {
    if (e.target !== e.currentTarget) return; // typing inside the inline editor
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      const cards = listRef.current?.querySelectorAll<HTMLElement>('.orch-card');
      draft.drop(step.key);
      // keep the focus in the list: the next card, else the previous one
      requestAnimationFrame(() => cards?.[Math.min(index + 1, cards.length - 1)]?.focus());
    } else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setEditing(step.key);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const cards = [...(listRef.current?.querySelectorAll<HTMLElement>('.orch-card') ?? [])];
      cards[Math.min(cards.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>, to: number) => {
    e.preventDefault();
    if (dragFrom !== null) draft.move(dragFrom, to);
    setDragFrom(null);
  };

  return (
    <div ref={listRef} className="orch-fleet__list">
      {draft.drafts.map((step, index) => {
        const problem = draft.problem && draft.problem.step === index + 1 ? draft.problem.message : null;
        const deps = step.dependsOn.map((k) => draft.drafts.findIndex((d) => d.key === k) + 1).filter((i) => i > 0);
        return (
          <div
            key={step.key}
            className={dragFrom === index ? 'orch-fleet__item orch-fleet__item--dragging' : 'orch-fleet__item'}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => onDrop(e, index)}
          >
            <span className="orch-fleet__index">{index + 1}</span>
            <div
              className={problem ? 'orch-card orch-card--draft orch-card--dashed orch-card--invalid' : 'orch-card orch-card--draft orch-card--dashed'}
              tabIndex={0}
              draggable={editing !== step.key}
              onDragStart={() => setDragFrom(index)}
              onDragEnd={() => setDragFrom(null)}
              onKeyDown={(e) => onCardKey(e, step, index)}
              aria-label={`Draft step ${index + 1}: ${step.name}`}
            >
              <div className="orch-card__head">
                <StateIcon kind="pending" size={13} />
                <span className="orch-card__name truncate">{step.name}</span>
                {deps.length > 0 && <span className="orch-card__after">after {deps.join(' · ')}</span>}
                <span className="app-flex-spacer" />
                <button
                  type="button"
                  className="orch-card__icon"
                  title="Edit this step"
                  aria-pressed={editing === step.key}
                  onClick={() => setEditing(editing === step.key ? null : step.key)}
                >
                  <Pencil size={12} aria-hidden />
                </button>
                <button type="button" className="orch-card__icon" title="Drop this step · ⌫" onClick={() => draft.drop(step.key)}>
                  <X size={12} aria-hidden />
                </button>
              </div>
              {editing === step.key ? (
                <DraftEditor step={step} earlier={draft.drafts.slice(0, index)} scope={config.scope} nameOf={nameOf} draft={draft} onDone={() => setEditing(null)} />
              ) : (
                <>
                  <div className="orch-card__brief">{step.brief || <span className="orch-card__placeholder">No brief yet — ✎ to write one</span>}</div>
                  <div className="orch-card__chips">
                    <span className="orch-chip">
                      <span className="orch-chip__label">Project</span>
                      <span className="orch-chip__value">{nameOf(step.projectId)}</span>
                    </span>
                    {(step.branch || config.childDefaults.worktree) && (
                      <span className="orch-chip orch-chip--mono">
                        <GitBranch size={11} aria-hidden />
                        <span className="orch-chip__value">{step.branch || 'own worktree'}</span>
                      </span>
                    )}
                    <span className="orch-chip">
                      <span className="orch-chip__label">Model</span>
                      <span className="orch-chip__value">{step.model || config.childDefaults.model || 'default'}</span>
                    </span>
                  </div>
                </>
              )}
              {problem && <div className="orch-card__danger">{problem}</div>}
            </div>
          </div>
        );
      })}
      {draft.problem?.step === 0 && <div className="orch-card__danger orch-fleet__plan-problem">{draft.problem.message}</div>}
      <button type="button" className="orch-fleet__add" onClick={draft.add}>
        <Plus size={12} aria-hidden /> Add a session to the plan
      </button>
    </div>
  );
}

function DraftEditor({
  step,
  earlier,
  scope,
  nameOf,
  draft,
  onDone,
}: {
  step: DraftStep;
  earlier: readonly DraftStep[];
  scope: readonly string[];
  nameOf: (id: string) => string;
  draft: DraftPlan;
  onDone: () => void;
}) {
  const update = (patch: Partial<Omit<DraftStep, 'key'>>) => draft.update(step.key, patch);
  return (
    <div className="orch-edit" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onDone())}>
      <label className="orch-edit__field">
        <span className="orch-edit__label">Name</span>
        <input className="orch-edit__input orch-edit__input--mono" value={step.name} onChange={(e) => update({ name: e.target.value })} autoFocus />
      </label>
      <label className="orch-edit__field">
        <span className="orch-edit__label">Brief</span>
        <textarea className="orch-edit__input orch-edit__textarea" value={step.brief} onChange={(e) => update({ brief: e.target.value })} />
      </label>
      <div className="orch-edit__row">
        <label className="orch-edit__field">
          <span className="orch-edit__label">Project</span>
          <select className="orch-edit__input" value={step.projectId} onChange={(e) => update({ projectId: e.target.value })}>
            {!scope.includes(step.projectId) && <option value={step.projectId}>{nameOf(step.projectId)} (out of scope)</option>}
            {scope.map((id) => (
              <option key={id} value={id}>
                {nameOf(id)}
              </option>
            ))}
          </select>
        </label>
        <label className="orch-edit__field">
          <span className="orch-edit__label">Branch</span>
          <input className="orch-edit__input orch-edit__input--mono" value={step.branch} placeholder="default" onChange={(e) => update({ branch: e.target.value })} />
        </label>
        <label className="orch-edit__field">
          <span className="orch-edit__label">Model</span>
          <input className="orch-edit__input orch-edit__input--mono" value={step.model} placeholder="default" onChange={(e) => update({ model: e.target.value })} />
        </label>
      </div>
      {earlier.length > 0 && (
        <div className="orch-edit__field">
          <span className="orch-edit__label">Waits on</span>
          <div className="orch-edit__deps">
            {earlier.map((d, i) => {
              const on = step.dependsOn.includes(d.key);
              return (
                <button
                  key={d.key}
                  type="button"
                  className={on ? 'orch-chip orch-chip--toggle orch-chip--on' : 'orch-chip orch-chip--toggle'}
                  aria-pressed={on}
                  onClick={() => update({ dependsOn: on ? step.dependsOn.filter((k) => k !== d.key) : [...step.dependsOn, d.key] })}
                >
                  <span className="orch-chip__label">{i + 1}</span>
                  <span className="orch-chip__value">{d.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="orch-edit__actions">
        <Button size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
