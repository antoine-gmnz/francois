// FRAN-65 (Figma S2 "Fleet pulse" 417:42395) — the fleet in one 5px bar: what needs you, what runs,
// what finished while you were elsewhere, what rests. Pure; FleetPulse.tsx draws it.
//
// The four segments PARTITION the sessions in view: a finished turn you have not seen is `new` and
// therefore not also `idle`. Archived sessions are history and take no width. Read from the state
// bands themselves, before children move into their conductor's tree, so every session counts once
// and the figures follow the project scope and the filter.

import type { SessionState, RosterStateNode } from './state-groups';
import type { UnseenTurns } from '../../lib/unseen-turns';

export type PulseKey = 'attention' | 'running' | 'fresh' | 'idle';

export interface PulseSegment {
  key: PulseKey;
  count: number;
  label: string;
  /** The band a click scrolls to. */
  band: SessionState;
}

/** `orphans`: waiting Cohorte features with no session — rows of NEEDS YOU all the same. */
export function fleetPulse(nodes: readonly RosterStateNode[], unseen: UnseenTurns, orphans = 0): PulseSegment[] {
  const of = (state: SessionState) => nodes.find((n) => n.state === state)?.sessions ?? [];
  const idle = of('idle');
  const fresh = idle.filter((s) => unseen[s.id]).length;
  return [
    { key: 'attention', count: of('attention').length + orphans, label: 'needs you', band: 'attention' },
    { key: 'running', count: of('running').length, label: 'running', band: 'running' },
    { key: 'fresh', count: fresh, label: 'new', band: 'idle' },
    { key: 'idle', count: idle.length - fresh, label: 'idle', band: 'idle' },
  ];
}
