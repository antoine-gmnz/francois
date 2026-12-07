// cohorte-native-v4 FR-37 — run one actions-menu item: the slash command becomes
// the first message of a new session in the project (current account), or goes
// into the focused idle session of that project when `Alt` is held.

import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore, type CohorteMenuContext } from '../../lib/cohorteStore';
import { inRoot, pathKey } from '../../lib/path';
import { useStore } from '../../lib/store';
import { launchSlash } from './actions';
import { slashCommand, targetMode, type CohorteMenuItem } from './actions-menu';

export interface RunItemOptions {
  ticket?: string | null;
  alt?: boolean;
  projectId?: string;
  accountId?: string;
}

/** `path` is `root` itself or lies under it — by path segment, so `/work/app2` is not under `/work/app`. */
export function atOrUnder(path: string, root: string): boolean {
  return pathKey(path) === pathKey(root) || inRoot(path, root);
}

/** The focused session when it is idle and lives under `cwd`'s project. */
export function focusedIdleSession(cwd: string): SessionMeta | null {
  const st = useStore.getState();
  const s = st.sessions.find((x) => x.id === st.lastFocusedSessionId) ?? null;
  return s && s.status === 'idle' && atOrUnder(s.cwd, cwd) ? s : null;
}

export async function runItem(item: CohorteMenuItem, cwd: string, opts: RunItemOptions = {}): Promise<boolean> {
  const text = slashCommand(item, opts.ticket);
  if (text === null) return false;
  const idle = focusedIdleSession(cwd);
  const into = targetMode({ alt: opts.alt === true, focusedIdleSession: idle !== null }) === 'focused' ? idle : null;
  return launchSlash(cwd, text, { into, projectId: opts.projectId, accountId: opts.accountId });
}

/** What the menu opens for: the active session's project (else the active project), else the active session's folder. */
export function menuContext(): CohorteMenuContext | null {
  const st = useStore.getState();
  const session = st.sessions.find((s) => s.id === st.activeSessionId) ?? null;
  const project = st.projects.find((p) => p.id === (session?.projectId ?? st.activeProjectId)) ?? null;
  const cwd = project?.root ?? session?.cwd ?? null;
  if (!cwd) return null;
  const d = useCohorteStore.getState().detections[cwd];
  return {
    cwd,
    root: d?.state === 'detected' ? (d.root ?? null) : null,
    projectId: project?.id,
    accountId: session?.accountId ?? project?.defaults.accountId,
  };
}
