// Pure helpers for the session header (SessionHeader.tsx) — redesign "Graphite &
// Signal", Figma "Session header" 131:512.

import type { SessionMeta } from '../../contract/common';
import type { FleetState } from '../../contract/orchestrator';
import { displayWslCwd } from '../../contract/wsl-filesystem';
import { orchestratorPhase, orchestratorPillText } from '../lib/orchestrator-attention';
import { abbreviate } from '../lib/path';

export interface SessionMetaLine {
  /** The worktree's branch label, or null for a session in the main checkout. */
  branch: string | null;
  /** What the meta line reads. */
  text: string;
  /** The full (abbreviated) cwd, for the hover title. */
  title: string;
}

/**
 * The line under the session name. A worktree session reads its branch the way
 * the design draws it (`feat/auth-retry  /  worktree`). A session in the main
 * checkout has no branch the frontend knows — the roster runs no branch probe —
 * so it names where it runs instead: the cwd, `~`-abbreviated (Linux form for WSL).
 */
export function sessionMetaLine(
  session: Pick<SessionMeta, 'cwd'>,
  home: string,
  branchLabel: string | null,
  /** jira-cohorte-bridge FR-9c: a cohorte host's `<feature.branch> / cohorte · <stage>` — cohorte's worktree, not the host's. */
  hostLine: string | null = null,
): SessionMetaLine {
  const path = displayWslCwd(session.cwd) ?? abbreviate(session.cwd, home);
  if (hostLine) return { branch: hostLine, text: hostLine, title: path };
  if (branchLabel) return { branch: branchLabel, text: `${branchLabel}  /  worktree`, title: path };
  return { branch: null, text: path, title: path };
}

// ---------- orchestrator FR-21 / FR-26 (Figma 60 "Session header" 330:30608) ----------

/** The meta line of an orchestrator: `orchestrator  /  orbit · docs · infra` (its marker scope). */
export function orchestratorCrumb(
  session: Pick<SessionMeta, 'orchestrator'>,
  projects: readonly { id: string; name: string }[],
): string {
  const names = (session.orchestrator?.scope ?? []).map((id) => projects.find((p) => p.id === id)?.name ?? id);
  return names.length > 0 ? `orchestrator  /  ${names.join(' · ')}` : 'orchestrator';
}

export interface OrchestratorPill {
  tone: 'attention' | 'running';
  /** The caller appends ` · <elapsed>` when `ticks`. */
  text: string;
  /** Conducting: the clock keeps running after the orchestrator's own turn settles (§7.7). */
  ticks: boolean;
}

/**
 * The status pill of an orchestrator, by the roster row's precedence: a pending plan (violet,
 * the thing waiting on you) → the orchestrator's OWN ask or failure (null: the ordinary chip says
 * it, so it never hides behind *Conducting*) → conducting (cyan) → null (the ordinary chip).
 */
export function orchestratorPill(
  session: Pick<SessionMeta, 'status'>,
  fleet: FleetState | undefined,
  sessions: readonly SessionMeta[],
): OrchestratorPill | null {
  const phase = orchestratorPhase(fleet, sessions);
  const text = orchestratorPillText(phase);
  if (text === null) return null;
  if (phase.kind === 'pending' || phase.kind === 'yes') return { tone: 'attention', text, ticks: false };
  const own = session.status;
  if (own === 'awaiting_approval' || own === 'awaiting_input' || own === 'error') return null;
  return { tone: 'running', text, ticks: true };
}

/**
 * What stands in for `Stop` (FR-26). *Pause fleet / Resume* follows `paused` whatever the turn
 * does — a restart loads paused (FR-24) and Stop all pauses (FR-18), so *Resume* must be
 * reachable with nothing running. *Stop all* shows while there is anything to brake: the
 * orchestrator's own turn or an active step.
 */
export function orchestratorControls(
  busy: boolean,
  fleet: FleetState | undefined,
): { pause: 'Pause fleet' | 'Resume' | null; stopAll: boolean } {
  return {
    pause: fleet ? (fleet.paused ? 'Resume' : 'Pause fleet') : null,
    stopAll: busy || (fleet?.steps.some((s) => s.state === 'active') ?? false),
  };
}
