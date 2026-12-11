// FRAN-79 (CL-4) — the feature view in compartments, as pure data: the one line
// under the phase bar, the ticket card (right column, top) and the Run box
// (right column, below it). Figma C1 421:44610.

import type { CohorteFeature, CohorteFeatureState, CohorteTicket } from '../../../contract/cohorte-native-v4';
import { clock, headline } from './feature-detail';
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

export function phaseLine(state: CohorteFeatureState, now: number): PhaseLine {
  const f = state.feature;
  const cp = f.phase === 'checkpoint' && f.checkpoint ? /^cp(\d)$/i.exec(f.checkpoint.kind) : null;
  const at = PHASES.indexOf(f.phase as (typeof PHASES)[number]);
  const head = headline(state, now);
  const doing = head.tone === 'attention' && cardKind(state) === 'lead' ? 'the lead is waiting on you' : uncap(head.label);
  return { phase: cp ? `Checkpoint ${cp[1]}` : cap(f.phase), step: at >= 0 ? at + 1 : null, total: PHASES.length, doing };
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
