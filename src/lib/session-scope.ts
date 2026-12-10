// Which project a session is listed under (orchestrator FR-28). An orchestrator has no
// projectId: it is listed under every project in its marker's scope (and under All
// projects); a child is filtered by its own projectId, like any session.

import type { ProjectId, SessionMeta } from '../../contract/common';

export function sessionInProject(session: SessionMeta, projectId: ProjectId): boolean {
  return session.projectId === projectId || (session.orchestrator?.scope.includes(projectId) ?? false);
}

/** `null` = All projects: everything, same array. */
export function filterSessionsInProject(sessions: SessionMeta[], projectId: ProjectId | null): SessionMeta[] {
  if (projectId === null) return sessions;
  return sessions.filter((s) => sessionInProject(s, projectId));
}
