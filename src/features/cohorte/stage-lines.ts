// cohorte-lisible-front FR-9/FR-10 (FRAN-82, CL-7) — the tail's step lines drawn from the
// document's `stages[]`. A separate pass after `parseDriveTail`, which keeps every line:
// Cohorte prints two per stage (`▶ build · sonnet`, then `✓ build · done ($0.50)`), and here
// they become one row with the stage's state and duration. A line no stage matches is left alone.

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { DriveLine } from './drive-lines';
import { stageRows, type StageRow } from './feature-detail';

export interface StageLine {
  kind: 'stage';
  /** the tail's own line(s) */
  raw: string;
  row: StageRow;
}
export type OutputLine = DriveLine | StageLine;

/** `✓ build · done ($0.50)` / `✗ fix · stopped · note` */
const ENDED = /^[✓✗] (.+?) · /;
/** A drive records its start and its first stage from two processes. */
const START_SLACK_MS = 5_000;

/** One stage as the tail tells it: the line it started on, the line it ended on, or both. */
interface Unit {
  name: string;
  start: number | null;
  end: number | null;
}

function units(lines: readonly DriveLine[]): Unit[] {
  const out: Unit[] = [];
  lines.forEach((l, i) => {
    if (l.kind === 'step') {
      out.push({ name: l.name, start: i, end: null });
      return;
    }
    const name = l.kind === 'plain' ? ENDED.exec(l.text)?.[1] : undefined;
    if (!name) return;
    const open = out.filter((u) => u.name === name).slice(-1)[0];
    if (open && open.end === null) open.end = i;
    else out.push({ name, start: null, end: i });
  });
  return out;
}

/** Pairs `[a index, b index]` of a longest common subsequence, the latest ones winning a tie. */
function align(a: readonly string[], b: readonly string[]): [number, number][] {
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) len[i][j] = a[i - 1] === b[j - 1] ? len[i - 1][j - 1] + 1 : Math.max(len[i - 1][j], len[i][j - 1]);
  }
  const pairs: [number, number][] = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) pairs.push([--i, --j]);
    else if (len[i][j - 1] >= len[i - 1][j]) j--;
    else i--;
  }
  return pairs;
}

export function stagedLines(lines: readonly DriveLine[], state: CohorteFeatureState, now: number): OutputLine[] {
  const stages = state.feature.stages ?? [];
  const from = state.drive?.startedAt ? Date.parse(state.drive.startedAt) - START_SLACK_MS : NaN;
  // only this drive's stages: an earlier drive's `build` is not the one this tail announces
  const rows = stageRows(state.feature, now).filter((_, i) => {
    const at = stages[i].startedAt;
    return Number.isNaN(from) || !at || !(Date.parse(at) < from);
  });
  const told = units(lines);
  const out: (OutputLine | null)[] = [...lines];
  for (const [u, r] of align(told.map((x) => x.name), rows.map((x) => x.name))) {
    const { start, end } = told[u];
    const at = [start, end].filter((x): x is number => x !== null);
    const raw = at.map((x) => lines[x].raw).join('\n');
    for (const x of at) out[x] = null;
    out[at[0]] = { kind: 'stage', raw, row: rows[r] };
  }
  return out.filter((l): l is OutputLine => l !== null);
}

/** Whether the output already says how a stage went (the Runs table then starts folded, FR-15). */
export function drawsStage(lines: readonly OutputLine[]): boolean {
  return lines.some((l) => l.kind === 'stage');
}

/** The right end of a stage's row: how long it took, or how it ended. */
export function stepFigure(row: StageRow): string {
  const took = row.duration === '—' ? '' : row.duration;
  if (row.state === 'stopped') return 'stopped';
  if (row.state === 'failed') return took ? `failed · ${took}` : 'failed';
  return took;
}
