import { describe, expect, it } from 'vitest';
import noControl from '../../../src-tauri/src/cohorte/fixtures/v4.3.0/status-no-control.json';
import type { CohorteStage } from '../../../contract/cohorte-native-v4';
import { featureState } from './cohorte.testutil';
import { parseDriveTail } from './drive-lines';
import { drawsStage, stagedLines, stepFigure } from './stage-lines';

const NOW = Date.parse('2026-12-07T17:10:00Z');
const stage = (name: string, at: string, over: Partial<CohorteStage> = {}): CohorteStage => ({
  stage: name,
  model: 'sonnet',
  status: 'done',
  costUsd: 0.5,
  startedAt: `2026-12-07T${at}Z`,
  endedAt: `2026-12-07T${at.slice(0, 6)}59Z`,
  note: null,
  ...over,
});
const lines = (tail: string[], stages?: CohorteStage[], startedAt: string | null = null) =>
  stagedLines(parseDriveTail(tail), featureState({}, { stages, phase: 'building' }, { drive: { pid: 1, log: '', running: true, tail, startedAt } }), NOW);
const kinds = (l: ReturnType<typeof lines>) => l.map((x) => (x.kind === 'stage' ? `${x.row.name}:${x.row.state}` : x.kind));

describe('stagedLines (CL-7 FR-9/FR-10)', () => {
  it('changes nothing without stages', () => {
    const tail = ['▶ build · sonnet', '✓ build · done ($0.50)', 'x'];
    expect(lines(tail)).toEqual(parseDriveTail(tail));
    expect(lines(tail, [])).toEqual(parseDriveTail(tail));
  });

  it("draws a stage's start and end lines as one row, where it started", () => {
    const out = lines(['▶ build · sonnet', '  decider: Which? → zod (spec §5)', '✓ build · done ($0.50)', '▶ fix · sonnet'], [
      stage('build', '17:00:00'),
      stage('fix', '17:05:00', { status: 'running', endedAt: null, costUsd: null }),
    ]);
    expect(kinds(out)).toEqual(['build:done', 'speaker', 'fix:live']);
    expect(out[0].raw).toBe('▶ build · sonnet\n✓ build · done ($0.50)');
  });

  it('keeps the row at the end line when the start scrolled out', () => {
    expect(kinds(lines(['✗ fix · stopped · cancelled'], [stage('fix', '17:00:00', { status: 'stopped' })]))).toEqual(['fix:stopped']);
  });

  it('gives a repeated name its latest run, in order', () => {
    const stages = [stage('review', '17:00:00', { model: 'a' }), stage('fix', '17:02:00'), stage('review', '17:04:00', { model: 'b' })];
    const [only] = lines(['▶ review · b'], stages);
    expect(only.kind === 'stage' && only.row.model).toBe('b');
    const both = lines(['▶ review · a', '▶ fix · s', '▶ review · b'], stages);
    expect(both.map((l) => l.kind === 'stage' && l.row.model)).toEqual(['a', 'sonnet', 'b']);
  });

  it('leaves a step the document does not know yet as it is, without shifting the others', () => {
    const out = lines(['▶ build · s', '▶ review · s', '▶ fix · s', '▶ review · s'], [stage('build', '17:00:00'), stage('review', '17:01:00'), stage('fix', '17:02:00')]);
    expect(kinds(out)).toEqual(['build:done', 'review:done', 'fix:done', 'step']);
  });

  it("never takes a stage from before this drive", () => {
    expect(kinds(lines(['▶ build · s'], [stage('build', '10:00:00')], '2026-12-07T17:00:00Z'))).toEqual(['step']);
    expect(kinds(lines(['▶ build · s'], [stage('build', '17:00:01')], '2026-12-07T17:00:00Z'))).toEqual(['build:done']);
  });

  it('reads the real 4.3 document', () => {
    const stages = noControl.feature.stages as unknown as CohorteStage[];
    const out = lines(noControl.drive.tail, stages, noControl.drive.startedAt);
    expect(drawsStage(out)).toBe(true);
    expect(out.filter((l) => l.kind === 'step')).toEqual([]);
  });
});

describe('stepFigure', () => {
  const row = (state: 'done' | 'live' | 'failed' | 'stopped', duration = '3m 05s') => ({ key: '', name: '', model: '', cost: '', note: '', state, duration });
  it('is the duration, or how it ended', () => {
    expect(stepFigure(row('done'))).toBe('3m 05s');
    expect(stepFigure(row('live'))).toBe('3m 05s');
    expect(stepFigure(row('stopped'))).toBe('stopped');
    expect(stepFigure(row('failed'))).toBe('failed · 3m 05s');
    expect(stepFigure(row('failed', '—'))).toBe('failed');
    expect(stepFigure(row('done', '—'))).toBe('');
  });
});
