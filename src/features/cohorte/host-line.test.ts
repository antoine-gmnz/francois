// jira-cohorte-bridge FR-9c / FR-19 (JI-11) — the words a cohorte-driven host shows.
import { describe, expect, it } from 'vitest';
import type { CohorteStage } from '../../../contract/cohorte-native-v4';
import { featureState } from './cohorte.testutil';
import { autopilotLine, driveWord, hostHeaderLine, hostRosterLine, stageLabel } from './host-line';

const st = (stage: string, status: string): CohorteStage => ({ stage, status, model: null, costUsd: null, startedAt: null, endedAt: null, note: null });
const drive = { pid: 1, log: 'l', running: true, tail: [] };

describe('stageLabel', () => {
  it('names the running stage, with the round for review / fix', () => {
    expect(stageLabel(featureState({}, { stages: [st('build', 'running')] }).feature)).toBe('build');
    expect(stageLabel(featureState({}, { rounds: 1, stages: [st('build', 'done'), st('review', 'running')] }).feature)).toBe('review round 1');
    expect(stageLabel(featureState({}, { rounds: 2, stages: [st('review', 'done'), st('fix', 'running')] }).feature)).toBe('fix round 2');
  });

  it('after the autopilot the phase is the news, not the last agent stage', () => {
    const f = featureState({}, { phase: 'pr', rounds: 2, stages: [st('build', 'done'), st('verify', 'done')] }).feature;
    expect(stageLabel(f)).toBe('pr');
  });

  it('hostActive: done and abandoned features drive nothing', async () => {
    const { hostActive } = await import('./host-line');
    expect(hostActive(featureState({}, { phase: 'acceptance' }).feature)).toBe(true);
    expect(hostActive(featureState({}, { phase: 'done' }).feature)).toBe(false);
    expect(hostActive(featureState({}, { phase: 'abandoned' }).feature)).toBe(false);
  });

  it('falls back to the last stage, then to the phase', () => {
    expect(stageLabel(featureState({}, { stages: [st('build', 'done'), st('review', 'done')], rounds: 0 }).feature)).toBe('review');
    expect(stageLabel(featureState({}, { phase: 'framing' }).feature)).toBe('framing');
  });
});

describe('driveWord / hostRosterLine (FR-9c, frame 68)', () => {
  it('reads the mock strings', () => {
    const review = featureState({}, { rounds: 1, stages: [st('build', 'done'), st('review', 'running')] }, { drive });
    expect(hostRosterLine(review)).toBe('cohorte · review round 1 · autopilot');
    const build = featureState({}, { stages: [st('build', 'running')] }, { drive });
    expect(hostRosterLine(build)).toBe('cohorte · build · autopilot');
  });

  it('says waiting on you when the feature waits, and nothing when it is still', () => {
    const waiting = featureState({ code: 'checkpoint', word: 'cp3' }, { phase: 'checkpoint' });
    expect(driveWord(waiting)).toBe('waiting on you');
    expect(hostRosterLine(waiting)).toBe('cohorte · checkpoint · waiting on you');
    const still = featureState({}, { phase: 'pr' });
    expect(driveWord(still)).toBeNull();
    expect(hostRosterLine(still)).toBe('cohorte · pr');
  });
});

describe('hostHeaderLine (FR-9c)', () => {
  it('reads <branch> / cohorte · <stage>, or null without a branch', () => {
    const f = featureState({}, { branch: 'feat/orb-412', rounds: 1, stages: [st('review', 'running')] }).feature;
    expect(hostHeaderLine(f)).toBe('feat/orb-412 / cohorte · review round 1');
    expect(hostHeaderLine(featureState().feature)).toBeNull();
  });
});

describe('autopilotLine (FR-19)', () => {
  it('build ✓ · review round n · then fix, verify', () => {
    const f = featureState({}, { rounds: 1, stages: [st('learn', 'done'), st('build', 'done'), st('review', 'running')] }).feature;
    expect(autopilotLine(f)).toBe('build ✓ · review round 1 · then fix, verify');
  });

  it('a later record of a stage wins; a failure is marked', () => {
    const f = featureState({}, { rounds: 2, stages: [st('build', 'done'), st('review', 'done'), st('fix', 'done'), st('review', 'failed')] }).feature;
    expect(autopilotLine(f)).toBe('build ✓ · review ✗ · fix ✓ · then verify');
  });

  it('before and after the drive', () => {
    expect(autopilotLine(featureState({}, { phase: 'framing' }).feature)).toBe('build, review, fix, verify');
    expect(autopilotLine(featureState({}, { phase: 'pr' }).feature)).toBe('done');
  });
});
