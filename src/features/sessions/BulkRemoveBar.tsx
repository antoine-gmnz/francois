import { Trash2, X } from 'lucide-react';
import { useDelayedFlag } from '../../lib/hooks/useDelayedFlag';
import { Caret } from '../../ui/Loaders';
import type { BulkRemovalView } from './bulk-removal';
import './sidebar.css';

/**
 * The roster's picked rows (Ctrl/Cmd-click, Shift-click): a count, Remove… and clear. Remove… opens
 * the confirm in place — the fleets of picked orchestrators and every worktree go along unless
 * unticked; branches are kept.
 */
export function BulkRemoveBar({
  count,
  confirming,
  view,
  checking,
  withFleet,
  withWorktrees,
  removing,
  onStartConfirm,
  onBack,
  onClear,
  onToggleFleet,
  onToggleWorktrees,
  onRemove,
}: {
  count: number;
  confirming: boolean;
  view: BulkRemovalView;
  checking: boolean;
  withFleet: boolean;
  withWorktrees: boolean;
  removing: boolean;
  onStartConfirm: () => void;
  onBack: () => void;
  onClear: () => void;
  onToggleFleet: () => void;
  onToggleWorktrees: () => void;
  onRemove: () => void;
}): JSX.Element {
  const showCaret = useDelayedFlag(removing, 300);
  const optClass = (warn: boolean) => (warn ? 'context-menu__worktree-opt context-menu__worktree-opt--warn' : 'context-menu__worktree-opt');
  // A click inside must not reach the roster (focus) nor the window (menu close).
  return (
    <div className="bulk-remove" onClick={(e) => e.stopPropagation()}>
      {confirming ? (
        <>
          <div className="bulk-remove__title">{view.title}</div>
          {view.busyNote && <div className="context-menu__worktree-reason context-menu__worktree-opt--warn">{view.busyNote}</div>}
          <div className="context-menu__worktree">
            {view.fleetLabel && (
              <label className="context-menu__worktree-opt">
                <input type="checkbox" checked={withFleet} disabled={removing} onChange={onToggleFleet} />
                <span>{view.fleetLabel}</span>
              </label>
            )}
            {view.worktreesLabel &&
              (checking ? (
                <span className="context-menu__worktree-hint">checking worktrees…</span>
              ) : (
                <label className={optClass(view.worktreesWarning !== null)}>
                  <input type="checkbox" checked={withWorktrees} disabled={removing} onChange={onToggleWorktrees} />
                  <span>
                    {view.worktreesLabel}
                    <div className="context-menu__worktree-reason">
                      {view.worktreesWarning ? `${view.worktreesWarning} — branches are kept` : 'branches are kept'}
                    </div>
                  </span>
                </label>
              ))}
          </div>
          <div className="context-menu__actions">
            <button type="button" className="context-menu__action" disabled={removing} onClick={onBack}>
              Cancel
            </button>
            <button
              type="button"
              className="context-menu__action context-menu__action--danger"
              disabled={removing || checking}
              aria-busy={removing}
              onClick={onRemove}
            >
              {showCaret ? <Caret>Removing</Caret> : 'Remove'}
            </button>
          </div>
        </>
      ) : (
        <div className="bulk-remove__row">
          <span className="bulk-remove__count">{count} selected</span>
          <button type="button" className="bulk-remove__btn bulk-remove__btn--danger" onClick={onStartConfirm}>
            <Trash2 size={13} />
            Remove…
          </button>
          <button type="button" className="bulk-remove__btn" title="Clear the selection · Esc" onClick={onClear}>
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
