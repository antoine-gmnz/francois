// The roster's project scope — FRAN-66 (Figma S2 417:42414 and 407:42019 "Scope control"): one
// control, `All projects  20 ▾` or `orbit  5 ⛨1 ▾`, that opens the project scope picker (Figma 24,
// 134:4687). Scoped to one project it keeps the cue the old chip row carried: the approval glyph and
// how many OTHER projects have a session waiting on you.
//
// Mounted for the app's lifetime (the roster is hidden, never unmounted), so it also owns the
// project-registry load (projects FR-11).

import { useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { usePendingOrchestratorIds } from '../../lib/hooks/usePendingOrchestratorIds';
import { useStore } from '../../lib/store';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { useProjectRegistrySync } from '../projects/useProjectRegistrySync';
import { ProjectScopePicker } from './ProjectScopePicker';
import { scopeControl } from './scope-control';
import './scope-control.css';

/** The picker's width (Figma 134:4687), for keeping it inside the window. */
const PICKER_WIDTH = 304;

export function ScopeControl(): JSX.Element {
  const projects = useStore((s) => s.projects);
  const sessions = useStore((s) => s.sessions);
  const activeProjectId = useStore((s) => s.activeProjectId);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useProjectRegistrySync();
  useDismiss(rootRef, { onEscape: () => setOpen(false), onOutsideClick: () => setOpen(false), enabled: open });

  // orchestrator FR-21: a pending plan needs you — its scope projects count as waiting.
  const view = scopeControl(projects, sessions, activeProjectId, usePendingOrchestratorIds());

  // The picker opens under the control, left-aligned to it (it is wider than the
  // roster), and is kept inside the window.
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const place = () => {
      const r = rootRef.current?.getBoundingClientRect();
      if (r) setPosition({ left: Math.max(8, Math.min(r.left - 8, window.innerWidth - PICKER_WIDTH - 8)), top: r.bottom + 6 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const elsewhere = `${view.waitingElsewhere} other ${view.waitingElsewhere === 1 ? 'project has' : 'projects have'} a session waiting on you`;

  return (
    <div ref={rootRef} className="scope-control">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className={open ? 'scope-control__trigger scope-control__trigger--open' : 'scope-control__trigger'}
        title={view.waitingElsewhere > 0 ? `${view.label} — ${elsewhere}` : `${view.label} · switch or manage projects`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.stopPropagation();
        }}
      >
        <Icon name="folder" size={14} className="scope-control__icon" />
        <span className="scope-control__label truncate">{view.label}</span>
        <span className="scope-control__count">{view.count}</span>
        {view.waitingElsewhere > 0 && (
          <span className="scope-control__waiting" aria-label={elsewhere}>
            <StateIcon kind="approval" size={12} />
            {view.waitingElsewhere}
          </span>
        )}
        <Icon name="chevron-down" size={14} className="scope-control__icon" />
      </button>
      {open && <ProjectScopePicker position={position} onClose={() => setOpen(false)} />}
    </div>
  );
}
