// One chip of the Orchestrator body's child-defaults row (Figma 62 "Defaults",
// 335:31527): `Label value`, opening a small menu under it. The open state is
// the body's (one menu at a time, and the body's Escape closes the menu before
// the modal); this component only owns the outside-click dismissal.

import { useRef, type ReactNode } from 'react';
import { useDismiss } from '../../lib/hooks/useDismiss';
import './orchestrator-form.css';

export function DefaultChip({
  label,
  value,
  open,
  onToggle,
  onDismiss,
  children,
}: {
  label: string;
  value: string;
  open: boolean;
  onToggle: () => void;
  onDismiss: () => void;
  children: ReactNode;
}): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  useDismiss(rootRef, { onOutsideClick: onDismiss, enabled: open });
  return (
    <div ref={rootRef} className="orch-form__chip-wrap">
      <button type="button" className="orch-form__chip" aria-haspopup="menu" aria-expanded={open} onClick={onToggle}>
        <span className="orch-form__chip-label">{label}</span>
        <span className="orch-form__chip-value">{value}</span>
      </button>
      {open && (
        <div role="menu" aria-label={label} className="orch-form__menu">
          {children}
        </div>
      )}
    </div>
  );
}

/** A radio row inside a DefaultChip (or the scope `+ add`) menu. */
export function MenuOption({ checked, onSelect, children }: { checked?: boolean; onSelect: () => void; children: ReactNode }): JSX.Element {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      className={checked ? 'orch-form__menu-item orch-form__menu-item--on' : 'orch-form__menu-item'}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}
