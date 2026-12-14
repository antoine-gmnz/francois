// jira-multi-account FR-49 (MJ-9, FRAN-102) — whose Jira a cohorte root's keys are. A cohorte id
// starts with a Jira key (`web-12-…`), which does not say its site: the root does, through the
// Jira projects mapped to the Francois project that holds it. When one key comes from two sites in
// one root nobody can tell, and nothing is linked. The frontend's copy of the core's rule
// (`jira::link::linkable`, `jira::roots`), tested on the same vectors; the core decides every write.

import type { CohorteDetection } from '../../contract/cohorte-native-v4';
import type { JiraSite, TicketRef } from '../../contract/common';
import type { JiraConnection, JiraProjectMapping } from '../../contract/jira-tickets';
import type { ProjectMeta } from '../../contract/projects';
import { projectKeyOf } from './jira-resolve';
import { pathKey } from './path';

export interface RootScope {
  mappings: readonly JiraProjectMapping[];
  /** Null until read: a mapping's site is then not known yet. */
  connections: readonly JiraConnection[] | null;
  projects: readonly Pick<ProjectMeta, 'id' | 'root'>[];
  detections: Readonly<Record<string, CohorteDetection>>;
}

/** Whether a ticket may be linked to the cohorte ticket of `root` that carries its key. */
export type TicketLink = (root: string, ticket: Pick<TicketRef, 'site' | 'key'>) => boolean;

/** The project's folder is the root, or inside it — as detected, or by its path until it is. */
function holds(root: string, dir: string, detection: CohorteDetection | undefined): boolean {
  const r = pathKey(root);
  if (detection) return detection.state === 'detected' && !!detection.root && pathKey(detection.root) === r;
  const d = pathKey(dir);
  return d === r || d.startsWith(`${r}/`);
}

function mappingsOf(root: string, scope: RootScope): JiraProjectMapping[] {
  return scope.mappings.filter((m) => {
    const project = scope.projects.find((p) => p.id === m.projectId);
    return !!project && !!m.connectionId && holds(root, project.root, scope.detections[project.root]);
  });
}

/** The sites `jiraProjectKey` is mapped from in this root. Two or more: the key is ambiguous. */
export function sitesInRoot(root: string, jiraProjectKey: string, scope: RootScope): JiraSite[] {
  const own = mappingsOf(root, scope).filter((m) => m.jiraProjectKey === jiraProjectKey);
  const sites = own.map((m) => scope.connections?.find((c) => c.id === m.connectionId)?.site);
  return [...new Set(sites.filter((s): s is JiraSite => !!s))].sort();
}

export function ticketLinkIn(scope: RootScope): TicketLink {
  return (root, ticket) => {
    if (!ticket.site) return false;
    const project = projectKeyOf(ticket.key);
    // The roster draws before the accounts are read: the only one of that key answers until then.
    if (!scope.connections) {
      const own = mappingsOf(root, scope).filter((m) => m.jiraProjectKey === project);
      return new Set(own.map((m) => m.connectionId)).size === 1;
    }
    const sites = sitesInRoot(root, project, scope);
    return sites.length === 1 && sites[0] === ticket.site;
  };
}

export interface AmbiguousKey {
  jiraProjectKey: string;
  root: string;
  sites: JiraSite[];
}

/** Every key no cohorte ticket can be linked through, for Settings to say it. */
export function ambiguousKeys(scope: RootScope): AmbiguousKey[] {
  const roots = [...new Set(Object.values(scope.detections).flatMap((d) => (d.state === 'detected' && d.root ? [d.root] : [])))];
  const keys = [...new Set(scope.mappings.map((m) => m.jiraProjectKey))];
  return roots
    .flatMap((root) => keys.map((jiraProjectKey) => ({ jiraProjectKey, root, sites: sitesInRoot(root, jiraProjectKey, scope) })))
    .filter((k) => k.sites.length > 1);
}

export function ambiguousLine(k: AmbiguousKey): string {
  return (
    `${k.jiraProjectKey} is mapped from ${k.sites.join(' and ')} in one cohorte project: a cohorte id does not say which one it names, ` +
    `so no ${k.jiraProjectKey} ticket is linked or mirrored there.`
  );
}
