import { describe, expect, it } from 'vitest';
import type { CohorteDetection, CohorteHealth } from '../../../contract/cohorte-native-v4';
import { costFigure, costLabel, detectionLine, healthSummaryLine, pageMode, problemChecks, unsupportedLine } from './settings';

const det: CohorteDetection = { state: 'detected', root: '/repo/orbit', cli: { version: '4.2.0', path: '/bin/cohorte' }, supportedRange: '>=4.2.0 <5.0.0' };
const health: CohorteHealth = {
  checks: [
    { id: 'a', label: 'A', status: 'ok', detail: '' },
    { id: 'b', label: 'B', status: 'warn', detail: 'd', fix: 'f' },
    { id: 'c', label: 'C', status: 'bad', detail: 'd' },
    { id: 'd', label: 'D', status: 'skip', detail: '' },
  ],
  summary: { ok: 11, warn: 2, bad: 0, skip: 1 },
  polledAt: 1,
};

describe('settings view model', () => {
  it('names the page mode from the detection', () => {
    expect(pageMode(null)).toBe('loading');
    expect(pageMode(det)).toBe('detected');
    expect(pageMode({ ...det, state: 'cli-incompatible' })).toBe('cli-incompatible');
  });

  it('words the detection and unsupported lines', () => {
    expect(detectionLine(det, 'work')).toBe('/repo/orbit · cohorte 4.2.0 · account work');
    expect(detectionLine(det, null)).toBe('/repo/orbit · cohorte 4.2.0');
    expect(unsupportedLine({ ...det, cli: { version: '3.0.0', path: 'x' } })).toBe('cohorte 3.0.0 is not supported — Francois needs >=4.2.0 <5.0.0.');
  });

  it('summarises health and lists only the non-ok checks, worst first', () => {
    expect(healthSummaryLine(health)).toBe('11 ok · 2 warn · 1 skipped');
    expect(problemChecks(health).map((c) => c.id)).toEqual(['c', 'b']);
  });

  it('formats cost', () => {
    expect(costFigure({ days: 30, costUsd: 12.3456, byCommand: [] })).toBe('$12.35');
    expect(costLabel(0)).toBe('$0');
    expect(costLabel(1.5)).toBe('$1.50');
  });
});
