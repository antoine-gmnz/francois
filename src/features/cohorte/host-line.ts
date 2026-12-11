// jira-cohorte-bridge FR-9c / FR-19 (JI-11, FRAN-38) — the words a cohorte-driven host session
// carries: the roster's second line (`cohorte · <stage> · <drive state>`), the header's second
// line (`<branch> / cohorte · <stage>`) and the Ticket tab's Autopilot row. Pure.
//
// ASSUMPTION (cohorte does not pin these words): the stage is the feature's running agent stage
// (`feature.stages`, the last record wins), else its last one — only while the phase is autopilot /
// building; otherwise the phase itself; review / fix carry
// `round <feature.rounds>` once a round has started. The drive state is `autopilot` while the
// drive runs, `waiting on you` while the feature waits on the person, otherwise nothing.

import type { CohorteFeature, CohorteFeatureState, CohorteStage } from '../../../contract/cohorte-native-v4';
import { isWaitingOnYou } from './linkage';

const ROUNDED = new Set(['review', 'fix']);

function roundLabel(stage: string, rounds: number): string {
  return ROUNDED.has(stage) && rounds > 0 ? `${stage} round ${rounds}` : stage;
}

function lastRecord(stages: readonly CohorteStage[], name?: string): CohorteStage | undefined {
  for (let i = stages.length - 1; i >= 0; i--) if (name === undefined || stages[i].stage === name) return stages[i];
  return undefined;
}

/** The phases in which cohorte's agent stages are the news (outside them, the phase is). */
const DRIVING_PHASES = new Set(['autopilot', 'building']);

/**
 * FR-10's "still driven": a host whose feature is done or abandoned is no longer driven by
 * cohorte — its roster line, header line and pinned line go back to the session's own.
 */
export function hostActive(f: CohorteFeature): boolean {
  return f.phase !== 'done' && f.phase !== 'abandoned';
}

export function stageLabel(f: CohorteFeature): string {
  if (!DRIVING_PHASES.has(f.phase)) return f.phase;
  const stages = f.stages ?? [];
  const running = [...stages].reverse().find((s) => s.status === 'running');
  const cur = running ?? lastRecord(stages);
  return cur ? roundLabel(cur.stage, f.rounds) : f.phase;
}

export function driveWord(state: CohorteFeatureState): string | null {
  if (state.drive?.running) return 'autopilot';
  if (isWaitingOnYou(state.waiting.code)) return 'waiting on you';
  return null;
}

/** FR-9c: the roster row's second line for a host. */
export function hostRosterLine(state: CohorteFeatureState): string {
  return ['cohorte', stageLabel(state.feature), driveWord(state)].filter((p): p is string => p !== null).join(' · ');
}

/** FR-9c: the session header's second line for a host; null while the feature has no branch. */
export function hostHeaderLine(f: CohorteFeature): string | null {
  return f.branch ? `${f.branch} / cohorte · ${stageLabel(f)}` : null;
}

/** cohorte's autopilot pipeline, in order (ASSUMPTION: 4.2's `autopilot` runs these). */
export const AUTOPILOT_STAGES = ['build', 'review', 'fix', 'verify'] as const;
const AFTER_AUTOPILOT = new Set(['pr', 'merging', 'closing', 'done']);

/** FR-19's Autopilot row: `build ✓ · review round 1 · then fix, verify`. */
export function autopilotLine(f: CohorteFeature): string {
  const stages = f.stages ?? [];
  const parts: string[] = [];
  const later: string[] = [];
  let seen = false;
  for (const name of AUTOPILOT_STAGES) {
    const rec = lastRecord(stages, name);
    if (rec && !later.length) {
      seen = true;
      if (rec.status === 'done') parts.push(`${name} ✓`);
      else if (rec.status === 'failed') parts.push(`${name} ✗`);
      else parts.push(roundLabel(name, f.rounds));
    } else later.push(name);
  }
  if (!seen) return AFTER_AUTOPILOT.has(f.phase) ? 'done' : later.join(', ');
  if (later.length) parts.push(`then ${later.join(', ')}`);
  return parts.join(' · ');
}
