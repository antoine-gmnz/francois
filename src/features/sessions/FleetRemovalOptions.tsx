import './sidebar.css';
import type { FleetRemovalView } from './fleet-removal';

/**
 * The remove-confirm's fleet step (orchestrator FR-25): take the sessions an orchestrator spawned
 * with it, and their worktrees. Both start ticked; the second only exists under the first,
 * since a worktree is never removed from under a session that stays.
 */
export function FleetRemovalOptions({
  view,
  checking,
  disabled,
  withSessions,
  withWorktrees,
  onToggleSessions,
  onToggleWorktrees,
}: {
  view: FleetRemovalView;
  checking: boolean;
  disabled: boolean;
  withSessions: boolean;
  withWorktrees: boolean;
  onToggleSessions: () => void;
  onToggleWorktrees: () => void;
}): JSX.Element {
  const optClass = (warn: boolean) => (warn ? 'context-menu__worktree-opt context-menu__worktree-opt--warn' : 'context-menu__worktree-opt');
  return (
    <div className="context-menu__worktree">
      <label className={optClass(view.busyNote !== null)}>
        <input type="checkbox" checked={withSessions} disabled={disabled} onChange={onToggleSessions} />
        <span>
          {view.sessionsLabel}
          {view.busyNote && <div className="context-menu__worktree-reason">{view.busyNote}</div>}
        </span>
      </label>
      {withSessions && view.worktreesLabel && (
        <div className="context-menu__worktree-nested">
          {checking ? (
            <span className="context-menu__worktree-hint">checking worktrees…</span>
          ) : (
            <label className={optClass(view.worktreesWarning !== null)}>
              <input type="checkbox" checked={withWorktrees} disabled={disabled} onChange={onToggleWorktrees} />
              <span>
                {view.worktreesLabel}
                <div className="context-menu__worktree-reason">
                  {view.worktreesWarning ? `${view.worktreesWarning} — branches are kept` : 'branches are kept'}
                </div>
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
