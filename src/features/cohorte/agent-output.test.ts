import { describe, expect, it } from 'vitest';
import type { CohorteFeature, CohorteQuestion, CohorteRun, CohorteRunEntry } from '../../../contract/cohorte-native-v4';
import leadPermission from '../../../src-tauri/src/cohorte/fixtures/v1.0.1/run-lead-permission.synthetic.json';
import { askedCommand, defaultRun, isPicked, outputItems, pendingApproval, pendingQuestions, runChoices, toolsLine, withPick } from './agent-output';

const surface: CohorteQuestion = {
  question: "Is the 'cohorte menu' the / popup?",
  header: 'Surface',
  multiSelect: false,
  options: [
    { label: 'Yes, the / popup (Recommended)', description: null },
    { label: 'Skills pane', description: null },
  ],
};
const extras: CohorteQuestion = { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'A', description: null }, { label: 'B', description: null }] };

const run = (entries: CohorteRunEntry[]): CohorteRun => ({ id: 'r', command: '/cohorte-plan x', model: 'opus', status: 'done', startedAt: null, endedAt: null, dropped: 0, entries });

describe('pendingQuestions', () => {
  it('returns the last question while no reply follows it', () => {
    const r = run([{ kind: 'text', at: 1, text: 'looking' }, { kind: 'question', at: 2, questions: [surface] }, { kind: 'result', at: 3, ok: false, costUsd: 1 }]);
    expect(pendingQuestions(r)).toEqual([surface]);
  });

  it('is null once replied, and with no run', () => {
    expect(pendingQuestions(run([{ kind: 'question', at: 2, questions: [surface] }, { kind: 'reply', at: 3, text: 'ok' }]))).toBeNull();
    expect(pendingQuestions(null)).toBeNull();
  });
});

describe('pendingApproval', () => {
  const ask: CohorteRunEntry = { kind: 'approval', at: 2, tool: 'Bash', summary: 'cohorte --help', decision: null };
  const stopped = (entries: CohorteRunEntry[]): CohorteRun => ({ ...run(entries), status: 'stopped' });

  it('is the permission a stopped run never got', () => {
    expect(pendingApproval(stopped([ask]))).toEqual({ tool: 'Bash', command: 'cohorte --help' });
  });

  it('is null once answered or replied, while running, and with no run', () => {
    expect(pendingApproval(stopped([{ ...ask, decision: 'allow' }]))).toBeNull();
    expect(pendingApproval(stopped([ask, { kind: 'reply', at: 3, text: 'skip it' }]))).toBeNull();
    expect(pendingApproval({ ...run([ask]), status: 'running' })).toBeNull();
    expect(pendingApproval(null)).toBeNull();
  });

  it('reads the command out of the JSON Cohorte really records for PowerShell, even cut short', () => {
    const summary = leadPermission.events.find((e) => e.kind === 'approval')?.summary ?? null;
    expect(askedCommand(summary)).toMatch(/^git log feat\/multi-provider-v2 --oneline -8; "--- unmerged";.*git ls-remote …$/);
    expect(askedCommand('npm test')).toBe('npm test');
    expect(askedCommand(null)).toBeNull();
  });

  it('is its own item in the transcript', () => {
    expect(outputItems([ask])).toEqual([{ kind: 'approval', key: '0', at: 2, tool: 'Bash', command: 'cohorte --help', decision: null }]);
  });
});

describe('withPick', () => {
  it('writes one line per question and replaces it on a new pick, keeping free text', () => {
    let d = withPick('', surface, 'Skills pane');
    expect(d).toBe('Surface: Skills pane');
    d = withPick(`${d}\nalso fix the colours`, surface, 'Yes, the / popup (Recommended)');
    expect(d).toBe('Surface: Yes, the / popup (Recommended)\nalso fix the colours');
    expect(isPicked(d, surface, 'Yes, the / popup (Recommended)')).toBe(true);
    expect(isPicked(d, surface, 'Skills pane')).toBe(false);
  });

  it('inserts a new answer line after the existing ones, before free text', () => {
    const d = withPick('Surface: Skills pane\nnote', extras, 'A');
    expect(d).toBe('Surface: Skills pane\nExtras: A\nnote');
  });

  it('toggles labels of a multi-select and drops the line when empty', () => {
    let d = withPick('', extras, 'A');
    d = withPick(d, extras, 'B');
    expect(d).toBe('Extras: A, B');
    d = withPick(d, extras, 'A');
    expect(d).toBe('Extras: B');
    expect(withPick(d, extras, 'B')).toBe('');
  });
});

describe('outputItems', () => {
  it('folds consecutive tools, marks answered questions and turns that ended to ask', () => {
    const items = outputItems([
      { kind: 'tool', at: 1, name: 'Grep', summary: 'src' },
      { kind: 'tool', at: 2, name: 'Read', summary: 'a.ts' },
      { kind: 'text', at: 3, text: 'found it' },
      { kind: 'question', at: 4, questions: [surface] },
      { kind: 'result', at: 5, ok: false, costUsd: 1.8 },
      { kind: 'reply', at: 6, text: 'go' },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['tools', 'text', 'question', 'result', 'reply']);
    expect(items[0]).toMatchObject({ calls: [{ name: 'Grep' }, { name: 'Read' }] });
    expect(items[2]).toMatchObject({ answered: true });
    expect(items[3]).toMatchObject({ asked: true });
  });

  it('summarises a tool group by frequency', () => {
    expect(toolsLine([{ name: 'Read' }, { name: 'Grep' }, { name: 'Read' }])).toBe('Read ×2 · Grep');
  });
});

describe('runChoices / defaultRun', () => {
  const f = { leadRunId: 'L', currentRunId: 'B', stages: [{ stage: 'build', runId: 'B', model: null, status: 'running', costUsd: null, startedAt: null, endedAt: null, note: null }] } as unknown as CohorteFeature;
  it('lists the lead then each stage once, and opens the current run first', () => {
    expect(runChoices(f)).toEqual([{ runId: 'L', label: 'lead' }, { runId: 'B', label: 'build' }]);
    expect(defaultRun(f)).toBe('B');
    expect(defaultRun({ ...f, currentRunId: null })).toBe('L');
  });
});
