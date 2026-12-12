// FRAN-79 (CL-4) — the feature view in compartments, as pure data: the one line
// under the phase bar, the ticket card (right column, top) and the Run box
// (right column, below it). Figma C1 421:44610.

import type { CohorteFeature, CohorteFeatureState, CohorteTicket } from '../../../contract/cohorte-native-v4';
import { clock, headline, track, TRACK, type Tone } from './feature-detail';
import { PHASES } from './feature-view';
import { costLabel } from './settings';
import { cardKind } from './waiting-card';

export interface PhaseLine {
  /** "Framing", "Checkpoint 2" */
  phase: string;
  /** 1-based position in PHASES; null once failed / abandoned / in a phase we do not know */
  step: number | null;
  total: number;
  /** what is going on, lower case: "the lead is waiting on you" */
  doing: string;
}

const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
const uncap = (s: string): string => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** Where Cohorte's generic `checkpoint` phase sits on the bar, by the checkpoint that is open. */
const CHECKPOINT_PHASE: Record<string, (typeof PHASES)[number]> = { cp0: 'framing', cp1: 'freezing', cp2: 'checkpoint', cp3: 'checkpoint', cp4: 'closing' };

export type SegmentState = 'done' | 'live' | 'todo' | 'failed' | 'abandoned';
export interface PhaseSegment {
  id: (typeof PHASES)[number];
  state: SegmentState;
}

/** Index in PHASES of the live (or stopped) segment, and how it ended; -1 for a phase we do not know. */
function position(f: CohorteFeature): { at: number; end: 'failed' | 'abandoned' | null } {
  if (f.phase === 'failed' || f.phase === 'abandoned') {
    // the five-step track already knows how far a finished-early feature got
    const stopped = track(f).findIndex((s) => s.state === 'failed' || s.state === 'abandoned');
    return { at: PHASES.indexOf(TRACK[Math.max(0, stopped)].phases[0]), end: f.phase === 'failed' ? 'failed' : 'abandoned' };
  }
  const phase = f.phase === 'checkpoint' && f.checkpoint ? (CHECKPOINT_PHASE[f.checkpoint.kind.toLowerCase()] ?? 'checkpoint') : f.phase;
  return { at: PHASES.indexOf(phase as (typeof PHASES)[number]), end: null };
}

/** The ten segments under the header: done up to the current phase, which is live (or failed / abandoned). */
export function phaseSegments(f: CohorteFeature): PhaseSegment[] {
  const { at, end } = position(f);
  return PHASES.map((id, i): PhaseSegment => ({
    id,
    state: f.phase === 'done' ? 'done' : at < 0 ? 'todo' : i < at ? 'done' : i === at ? (end ?? 'live') : 'todo',
  }));
}

/** The class that colours the live segment (and the line under it). */
export function phaseTone(f: CohorteFeature, tone: Tone): string {
  return `cohorte-phases cohorte-phases--${f.phase === 'failed' || f.phase === 'abandoned' ? f.phase : tone}`;
}

export function phaseLine(state: CohorteFeatureState, now: number): PhaseLine {
  const f = state.feature;
  const cp = f.phase === 'checkpoint' && f.checkpoint ? /^cp(\d)$/i.exec(f.checkpoint.kind) : null;
  const { at, end } = position(f);
  const head = headline(state, now);
  const doing = head.tone === 'attention' && cardKind(state) === 'lead' ? 'the lead is waiting on you' : uncap(head.label);
  return { phase: cp ? `Checkpoint ${cp[1]}` : cap(f.phase), step: at >= 0 && !end ? at + 1 : null, total: PHASES.length, doing };
}

export const CRITERIA_SHOWN = 3;

export interface TicketCard {
  tags: string[];
  need: string | null;
  criteria: string[];
  /** the first CRITERIA_SHOWN */
  shown: string[];
  /** how many sit behind "Show the whole ticket" */
  more: number;
  requester: string | null;
  updated: string;
}

export function ticketCard(t: CohorteTicket, now: number): TicketCard {
  const criteria = t.criteria.map((c) => c.trim()).filter(Boolean);
  return {
    tags: t.size !== '?' ? [t.type, t.priority, t.size] : [t.type, t.priority],
    need: t.need.trim() || null,
    criteria,
    shown: criteria.slice(0, CRITERIA_SHOWN),
    more: Math.max(0, criteria.length - CRITERIA_SHOWN),
    requester: t.requester.trim() || null,
    updated: clock(t.updated, now),
  };
}

export interface RunFact {
  label: string;
  value: string;
  /** PR only: the link to open */
  url?: string | null;
}

export function runFacts(f: CohorteFeature): RunFact[] {
  return [
    { label: 'Branch', value: f.branch || '—' },
    { label: 'Worktree', value: f.worktree || '—' },
    { label: 'PR', value: f.pr || '—', url: f.pr || null },
    { label: 'Rounds', value: String(f.rounds) },
    { label: 'Cost', value: costLabel(f.costUsd) },
  ];
}
