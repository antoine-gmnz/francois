// FRAN-66 (Figma 407:42019, "Scope control") — what the roster's single project control reads:
// the scope's name, its session count and, once scoped to one project, how many OTHER projects have
// a session waiting on you. Pure; ScopeControl.tsx renders it.

import { sessionInProject } from '../../lib/session-scope';
import type { SessionId, SessionMeta } from '../../../contract/common';
import { statusNeedsAttention } from '../../../contract/fleet-board';
import type { ProjectId, ProjectMeta } from '../../../contract/projects';

export const ALL_PROJECTS_LABEL = 'All projects';

export interface ScopeControlView {
  label: string;
  count: number;
  /** Other projects with a session blocked on you. Always 0 on All projects: the roster shows them. */
  waitingElsewhere: number;
}

export function scopeControl(
  projects: readonly ProjectMeta[],
  sessions: readonly SessionMeta[],
  activeProjectId: ProjectId | null,
  /** orchestrator FR-21: sessions that need you without a blocked status (a pending plan). */
  attentionIds: ReadonlySet<SessionId> = new Set(),
): ScopeControlView {
  if (activeProjectId === null) return { label: ALL_PROJECTS_LABEL, count: sessions.length, waitingElsewhere: 0 };
  const waiting = sessions.filter((s) => statusNeedsAttention(s.status) || attentionIds.has(s.id));
  return {
    // The registry may still be loading: say something truer than "All projects".
    label: projects.find((p) => p.id === activeProjectId)?.name ?? 'Project',
    count: sessions.filter((s) => sessionInProject(s, activeProjectId)).length,
    waitingElsewhere: projects.filter((p) => p.id !== activeProjectId && waiting.some((s) => sessionInProject(s, p.id))).length,
  };
}
