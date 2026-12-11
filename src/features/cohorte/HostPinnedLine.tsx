// jira-cohorte-bridge FR-9c (JI-11, design brief §Corrections 9) — the SESSION tab's pinned line
// for a cohorte host: *cohorte drives <KEY> in its own worktree — Open in the cohorte view*.
// cohorte runs its agents outside Francois, so the host's transcript is not where its work shows.

import type { SessionId } from '../../../contract/common';
import { useStore } from '../../lib/store';
import { Icon } from '../../ui/Icon';
import { openFeature } from './actions';
import { useHostFeature } from './useHostFeature';
import './cohorte.css';

export default function HostPinnedLine({ sessionId }: { sessionId: SessionId }): JSX.Element | null {
  const session = useStore((s) => s.sessions.find((x) => x.id === sessionId) ?? null);
  const host = useHostFeature(session);
  if (!session?.ticket || !host) return null;
  return (
    <div className="cohorte-host-line" role="note">
      <Icon name="cohorte" size={12} />
      <span className="cohorte-host-line__text truncate">cohorte drives {session.ticket.key} in its own worktree</span>
      <span>—</span>
      <button type="button" className="cohorte-host-line__open" onClick={() => openFeature(host.root, host.state.feature.ticketId)}>
        Open in the cohorte view
      </button>
    </div>
  );
}
