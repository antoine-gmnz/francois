// cohorte-native-v4 FR-34 (feature-detail amendment) — what the ticket screen
// says about one feature, as pure data: a five-step track whose labels belong to
// their own segments, one headline that never contradicts the drive, the agent
// runs and the decisions taken.

import type { CohorteDecision, CohorteFeature, CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { StateKind } from '../../ui/state-kind';
import { isWaitingOnYou } from './linkage';
import { costLabel } from './settings';
import { cardKind } from './waiting-card';

/** Cohorte's phases folded into the five steps a person thinks in. */
export const TRACK = [
  { id: 'frame', label: 'Frame', phases: ['provisioning', 'framing', 'cp1', 'freezing'], cp: ['cp0', 'cp1'] },
  { id: 'build', label: 'Build', phases: ['autopilot', 'cp2'], cp: ['cp2'] },
  { id: 'review', label: 'Review', phases: ['cp3'], cp: ['cp3'] },
  { id: 'ship', label: 'Ship', phases: ['shipping', 'pr', 'merging'], cp: ['merge'] },
  { id: 'close', label: 'Close', phases: ['closing', 'done'], cp: [] },
] as const;

export type TrackState = 'done' | 'live' | 'todo' | 'failed' | 'abandoned';
export interface TrackStep {
  id: string;
  label: string;
  state: TrackState;
  /** the raw Cohorte phase on the live step; empty elsewhere */
  detail: string;
}

const STAGE_STEP: [RegExp, number][] = [
  [/merg|ship|\bpr\b/i, 3],
  [/review|fix|verify/i, 2],
  [/build|implement|test/i, 1],
];

/** Index of the step a finished-early feature stopped in: the furthest its decisions or its runs got, else Frame. */
function stoppedAt(f: CohorteFeature): number {
  let at = 0;
  for (const d of f.decisions ?? []) at = Math.max(at, TRACK.findIndex((s) => (s.cp as readonly string[]).includes(d.stage.toLowerCase())));
  for (const s of f.stages ?? []) at = Math.max(at, STAGE_STEP.find(([re]) => re.test(s.stage))?.[1] ?? 0);
  return at;
}

export function track(f: CohorteFeature): TrackStep[] {
  const terminal: 'failed' | 'abandoned' | null = f.phase === 'failed' ? 'failed' : f.phase === 'abandoned' ? 'abandoned' : null;
  // An open checkpoint says which step it belongs to better than the phase.
  const byCheckpoint = f.checkpoint ? TRACK.findIndex((s) => (s.cp as readonly string[]).includes(f.checkpoint?.kind ?? '')) : -1;
  const at = terminal ? stoppedAt(f) : byCheckpoint >= 0 ? byCheckpoint : TRACK.findIndex((s) => (s.phases as readonly string[]).includes(f.phase));
  return TRACK.map((s, i): TrackStep => {
    let state: TrackState = 'todo';
    if (f.phase === 'done' || (at >= 0 && i < at)) state = 'done';
    else if (i === at) state = terminal ?? 'live';
    return { id: s.id, label: s.label, state, detail: state === 'live' ? f.phase : '' };
  });
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

const since = (iso: string | null | undefined, now: number): string | undefined => {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return undefined;
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};

export type Tone = 'running' | 'attention' | 'success' | 'danger' | 'idle';
export interface Headline {
  tone: Tone;
  label: string;
  /** one sentence saying what is going on */
  detail: string;
  /** how long it has been like this ("2m"), when known */
  since?: string;
}

/** The phases the lead works in, before the autopilot (`cp1` waits on you, not on the lead). */
export const LEAD_PHASES: ReadonlySet<string> = new Set(['provisioning', 'framing', 'freezing']);

/** The one line the screen leads with. A wait on you comes first (the core already drops a lead wait our own drive explains). */
export function headline(state: CohorteFeatureState, now: number): Headline {
  const { feature: f, waiting, drive } = state;
  if (f.phase === 'done') return { tone: 'success', label: 'Done', detail: 'Merged — nothing left to do.' };
  if (f.phase === 'abandoned') return { tone: 'idle', label: 'Abandoned', detail: 'This feature was abandoned; its worktree and branch are kept.' };
  if (waiting.code === 'error' || f.phase === 'failed') {
    return { tone: 'danger', label: 'Failed', detail: waiting.reason ?? f.error ?? 'The last run failed.' };
  }
  if (isWaitingOnYou(waiting.code)) {
    const kind = cardKind(state);
    const what = kind === 'lead' ? 'The lead needs your reply' : kind === 'merge' ? 'Ready to merge' : kind === 'lost' ? 'The process driving it stopped' : kind === 'cp2' && waiting.code === 'question' ? 'A question is parked for you' : `Checkpoint ${kind.toUpperCase()} needs your decision`;
    return { tone: 'attention', label: 'Waiting on you', detail: `${what}.`, since: since(f.checkpoint?.openedAt ?? f.updatedAt, now) };
  }
  if (drive?.running) {
    const lead = LEAD_PHASES.has(f.phase);
    return {
      tone: 'running',
      label: lead ? 'Lead is working' : 'Autopilot is running',
      detail: lead ? 'The lead is framing the ticket. Its questions or its plan will appear here.' : `Cohorte is driving the ${f.phase} phase. You will be asked when it needs you.`,
      since: since(drive.startedAt, now),
    };
  }
  if (waiting.code === 'elsewhere') return { tone: 'idle', label: 'Driven elsewhere', detail: 'Another terminal or app is driving this feature.' };
  return { tone: 'idle', label: 'Nothing running', detail: `Parked in ${f.phase}. Nothing is driving it right now.`, since: since(f.updatedAt, now) };
}

export type RunState = 'done' | 'live' | 'failed' | 'stopped';
export const RUN_KIND: Record<RunState, StateKind> = { done: 'done', live: 'running', failed: 'failed', stopped: 'idle' };

export interface StageRow {
  key: string;
  name: string;
  model: string;
  state: RunState;
  duration: string;
  cost: string;
  note: string;
}

const TERMINAL = new Set(['done', 'failed', 'abandoned']);

export function stageRows(f: CohorteFeature, now: number): StageRow[] {
  return (f.stages ?? []).map((s, i): StageRow => {
    const status = s.status.toLowerCase();
    let state: RunState = status === 'running' ? 'live' : /fail|error/.test(status) ? 'failed' : /stop|cancel|abort/.test(status) ? 'stopped' : 'done';
    // A run the record still calls running on a finished feature was cut off — never show it live.
    if (state === 'live' && TERMINAL.has(f.phase)) state = 'stopped';
    const start = s.startedAt ? Date.parse(s.startedAt) : NaN;
    const end = s.endedAt ? Date.parse(s.endedAt) : state === 'live' ? now : NaN;
    return {
      key: `${i}:${s.stage}`,
      name: s.stage,
      model: s.model ?? '—',
      state,
      duration: Number.isNaN(start) || Number.isNaN(end) ? '—' : duration(end - start),
      cost: s.costUsd == null ? '—' : costLabel(s.costUsd),
      note: s.note ?? '',
    };
  });
}

export interface DecisionRow {
  key: string;
  stage: string;
  question: string;
  chosen: string;
  by: string;
  rationale: string;
  at: string;
}

const BY: Record<string, string> = { human: 'you', remote: 'relayed from a session', ui: 'another app', agent: 'an agent' };

export const decidedBy = (by: string): string => BY[by] ?? by;

/** The decisions taken, minus those another block already lists (`shown`). */
export function decisionRows(f: CohorteFeature, shown: readonly CohorteDecision[] = []): DecisionRow[] {
  return (f.decisions ?? []).filter((d) => !shown.includes(d)).map((d, i) => ({
    key: `${i}:${d.at}`,
    stage: d.stage.toUpperCase(),
    question: d.question,
    chosen: d.chosen,
    by: decidedBy(d.by),
    rationale: d.rationale ?? '',
    at: d.at,
  }));
}

/** "16:54" today, else "7 Dec 16:54" — local time. */
export function clock(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const hm = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${hm}`;
}
