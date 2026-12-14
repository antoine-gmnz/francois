// jira-multi-account FR-49 — one session against the rule of `cohorte-jira-root`. Pure.

import type { SessionMeta } from '../../../contract/common';
import type { TicketLink } from '../../lib/cohorte-jira-root';

/** Whether `session` is linked through its ticket in `root`. */
export function linksSession(link: TicketLink | null, root: string | null, session: Pick<SessionMeta, 'ticket'>): boolean {
  return !!link && !!root && !!session.ticket && link(root, session.ticket);
}
