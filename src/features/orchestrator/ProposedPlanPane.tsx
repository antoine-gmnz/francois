// orchestrator §8 "61" — the right column while a plan is pending: **PROPOSED PLAN · N sessions ·
// P projects · draft** (Figma "Fleet header" 334:31009, "Plan" 334:31034, "Add step" 334:31462).
// Read-only until *Edit plan* (on the Conductor's card); then each dashed card gets its pencil and
// ×, cards reorder by drag (pointer events — the webview's own file-drop handler swallows HTML5
// drag events on Windows) or Alt+↑/↓ on a focused card, ⌫/Delete on a focused card drops it, and
// *+ Add a session to the plan* sits last. Save → `orchestrator_editPlan`; Revert discards.
//
// ⌘⏎ / Ctrl+Enter approves while focus is inside this pane — not while the draft is dirty.
//
// While a Save is in flight the draft is frozen: the fields, ×, drag, keyboard moves and *Add*
// are all disabled (usePlanReview also ignores them), so nothing typed then is silently lost.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useModelCatalog } from '../../lib/hooks/useModelCatalog';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { dropInsertion, isApproveChord, planHeadline } from './plan-draft';
import { PlanStepCard } from './PlanStepCard';
import type { PlanReview } from './usePlanReview';
import './orchestrator-plan.css';

interface Drag {
  from: number;
  pointerId: number;
  startY: number;
  /** Insertion index among the OTHER cards (0..n-1) — moveStep's `to`. */
  to: number;
  moved: boolean;
}

/** Past this many px of travel a press becomes a drag (a click stays a click). */
const DRAG_SLOP = 4;
/** EditPlanInput.steps is 1..16. */
const MAX_STEPS = 16;

export function ProposedPlanPane({ review, accountId }: { review: PlanReview; accountId: string }) {
  const { steps, editing, dirty, saving, stepErrors, config } = review;
  const allProjects = useStore((s) => s.projects);
  const catalog = useModelCatalog(accountId);
  const cards = useRef(new Map<number, HTMLDivElement>());
  const [drag, setDrag] = useState<Drag | null>(null);
  // Refocus the card a keyboard move/drop landed on, once the new order has rendered.
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  useEffect(() => {
    if (focusIndex === null) return;
    cards.current.get(Math.min(focusIndex, steps.length - 1))?.focus();
    setFocusIndex(null);
  }, [focusIndex, steps.length]);

  const scope = config?.scope ?? [];
  const projects = scope.map((id) => ({
    id,
    name: allProjects.find((p) => p.id === id)?.name ?? steps.find((s) => s.projectId === id)?.projectName ?? id,
  }));
  const models = [...catalog.models.map((m) => ({ id: m.id, label: m.label }))];
  for (const s of steps) if (!models.some((m) => m.id === s.modelId)) models.push({ id: s.modelId, label: s.modelLabel || s.modelId });

  const onPaneKey = (e: KeyboardEvent<HTMLElement>) => {
    if (!isApproveChord(e)) return;
    e.preventDefault();
    e.stopPropagation();
    review.approve();
  };

  const onCardKey = (index: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    // Only the card itself: Backspace in its name field is a Backspace.
    if (!editing || saving || e.target !== e.currentTarget) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const to = index + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= steps.length) return;
      e.preventDefault();
      review.move(index, to);
      setFocusIndex(to);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      review.drop(index);
      setFocusIndex(index);
    }
  };

  /** Where a pointer at `y` would insert the dragged card among the others. */
  const insertionAt = (from: number, y: number): number =>
    dropInsertion(
      steps.map((_, i) => {
        const r = cards.current.get(i)?.getBoundingClientRect();
        return r ? r.top + r.height / 2 : null;
      }),
      from,
      y,
    );

  const pointerDown = (index: number) => (e: PointerEvent<HTMLDivElement>) => {
    if (!editing || saving || e.button !== 0 || steps.length < 2) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a, label')) return;
    // Captured at once, so a press that leaves the card sideways still delivers its pointerup.
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: index, pointerId: e.pointerId, startY: e.clientY, to: index, moved: false });
  };
  const pointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (e.buttons === 0) {
      setDrag(null);
      return;
    }
    if (!drag.moved && Math.abs(e.clientY - drag.startY) < DRAG_SLOP) return;
    setDrag({ ...drag, moved: true, to: insertionAt(drag.from, e.clientY) });
  };
  const pointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (e.type === 'pointerup' && drag.moved && drag.to !== drag.from) review.move(drag.from, drag.to);
    setDrag(null);
  };

  // The drop line: before the card now at the insertion index (in the others-only order), or
  // after the last card when inserting at the end.
  const dropMarker = (i: number): 'before' | 'after' | null => {
    if (!drag?.moved || drag.to === drag.from || i === drag.from) return null;
    const others = steps.map((_, k) => k).filter((k) => k !== drag.from);
    if (drag.to < others.length) return others[drag.to] === i ? 'before' : null;
    return others[others.length - 1] === i ? 'after' : null;
  };

  return (
    <section className="plan-pane" aria-label="Proposed plan" tabIndex={-1} onKeyDown={onPaneKey}>
      <header className="plan-pane__head">
        <span className="plan-pane__label">Proposed plan</span>
        <span className="plan-pane__count">{planHeadline(steps)}</span>
        <span className="plan-pane__gap" />
        {editing && <span className="plan-pane__hint">Drag to reorder · ⌫ drops a step</span>}
      </header>

      <div className="plan-pane__body scz">
        {steps.map((step, i) => {
          const marker = dropMarker(i);
          return (
            <PlanStepCard
              key={'key' in step && step.key !== undefined ? step.key : `${i}:${step.name}`}
              ref={(el) => {
                if (el) cards.current.set(i, el);
                else cards.current.delete(i);
              }}
              index={i}
              step={step}
              editing={editing}
              locked={saving}
              error={stepErrors[i + 1]}
              projects={projects}
              models={models}
              dragging={drag?.moved === true && drag.from === i}
              dropBefore={marker === 'before'}
              dropAfter={marker === 'after'}
              onEdit={(patch) => review.edit(i, patch)}
              onDrop={() => review.drop(i)}
              onKeyDown={onCardKey(i)}
              onPointerDown={pointerDown(i)}
              onPointerMove={pointerMove}
              onPointerUp={pointerUp}
            />
          );
        })}

        {editing && (
          <button type="button" className="plan-pane__add" disabled={saving || steps.length >= MAX_STEPS} onClick={review.add}>
            <Icon name="plus" size={13} />
            <span>Add a session to the plan</span>
          </button>
        )}
      </div>

      {editing && (
        <footer className="plan-pane__foot">
          {review.paneError !== null && <span className="plan-pane__error">{review.paneError}</span>}
          <span className="plan-pane__gap" />
          <Button variant="ghost" disabled={saving} onClick={review.revert}>
            Revert
          </Button>
          <Button disabled={!dirty || steps.length === 0} busy={saving} onClick={review.save}>
            Save
          </Button>
        </footer>
      )}
    </section>
  );
}
