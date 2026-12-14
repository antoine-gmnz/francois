// The `⋯` of a row of Settings › Jira (Figma 75e `468:57420`): every action the row does not show.
// Arrow keys move, Enter picks, Esc closes; focus goes back to the `⋯`.

import { useRef, useState } from 'react';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import './jira-settings.css';

export interface RowMenuItem {
  label: string;
  danger?: boolean;
  onSelect: () => void;
}

export default function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) ref.current?.querySelector('button')?.focus();
  };
  useDismiss(ref, { enabled: open, onEscape: () => close(true), onOutsideClick: () => close(false) });

  const move = (e: React.KeyboardEvent<HTMLElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };

  return (
    <span ref={ref} className="jira-menu" onClick={(e) => e.stopPropagation()}>
      <IconButton size={24} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="dots" size={14} />
      </IconButton>
      {open && (
        <div
          role="menu"
          aria-label={label}
          className="jira-menu__list"
          onKeyDown={move}
          onBlur={(e) => {
            if (!ref.current?.contains(e.relatedTarget as Node | null)) close(false);
          }}
        >
          {items.map((item, i) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              autoFocus={i === 0}
              className={item.danger ? 'jira-menu__item jira-menu__item--danger' : 'jira-menu__item'}
              onMouseEnter={(e) => e.currentTarget.focus()}
              onClick={() => {
                close(true);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
