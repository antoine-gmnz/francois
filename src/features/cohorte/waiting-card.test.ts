import { describe, expect, it } from 'vitest';
import { featureState } from './cohorte.testutil';
import { actErrorMessage, askLine, canRun, cardActions, cardBody, cardKind, cardLabel, decisionFor, drivenByLine, questionText, takesNote } from './waiting-card';

const cp = (kind: 'cp0' | 'cp1' | 'cp2' | 'cp3' | 'cp4', code: 'checkpoint' | 'person' = 'checkpoint') =>
  featureState({ code, word: 'checkpoint' }, { phase: 'checkpoint', checkpoint: { kind, reason: 'why', openedAt: 'x' } });

describe('cardKind', () => {
  it('derives the kind from the waiting code and the open checkpoint', () => {
    expect(cardKind(featureState())).toBe('none');
    expect(cardKind(featureState({ code: 'elsewhere' }))).toBe('elsewhere');
    expect(cardKind(featureState({ code: 'error', word: 'failed' }))).toBe('failed');
    expect(cardKind(featureState({ code: 'lead' }))).toBe('lead');
    expect(cardKind(featureState({ code: 'question', word: 'question' }))).toBe('cp2');
    expect(cardKind(cp('cp3'))).toBe('cp3');
    expect(cardKind(cp('cp0', 'person'))).toBe('cp0');
  });

  it('reads the words the 4.2.0 CLI really sends (phase-0 fixtures: code 2, waiting "cp2" / "framing")', () => {
    expect(cardKind(featureState({ code: 'checkpoint', word: 'cp2', reason: 'Which auth provider?' }, { phase: 'checkpoint' }))).toBe('cp2');
    // exit 0 with the word `framing`: nothing waits on the person
    expect(cardKind(featureState({ code: 'none', word: 'framing' }))).toBe('none');
    expect(cardKind(featureState({ code: 'elsewhere', word: 'elsewhere', reason: 'driven by cohorte ui (pid 65712)' }))).toBe('elsewhere');
  });

  it('falls back to the word, then the phase, then `other`', () => {
    expect(cardKind(featureState({ code: 'checkpoint', word: 'CP1' }))).toBe('cp1');
    expect(cardKind(featureState({ code: 'person', word: 'merge' }))).toBe('merge');
    expect(cardKind(featureState({ code: 'person', word: 'x' }, { phase: 'merging' }))).toBe('merge');
    expect(cardKind(featureState({ code: 'person', word: 'x' }, { phase: 'closing' }))).toBe('cp4');
    expect(cardKind(featureState({ code: 'person', word: 'x' }))).toBe('other');
  });
});

describe('labels and body', () => {
  it('labels per kind', () => {
    expect(cardLabel('cp2')).toBe('WAITING ON YOU · CP2');
    expect(cardLabel('merge')).toBe('WAITING ON YOU · MERGE');
    expect(cardLabel('elsewhere')).toBe('DRIVEN ELSEWHERE');
  });

  it('words the roster ask', () => {
    expect(askLine(featureState({ code: 'question', word: 'question' }))).toBe('T-42 · CP2 question');
    expect(askLine(cp('cp3'))).toBe('T-42 · CP3');
  });

  it('renders the reason and every question as plain text', () => {
    const s = featureState({ code: 'question', word: 'question', reason: 'Need input', questions: ['Which db?', { question: 'Which cache?' }, { x: 1 }] });
    expect(cardBody(s)).toEqual(['Need input', 'Which db?', 'Which cache?', '{"x":1}']);
    expect(questionText(7)).toBe('7');
  });

  it('adds the failure message once', () => {
    const s = featureState({ code: 'error', word: 'failed', reason: 'boom' }, { error: 'boom' });
    expect(cardBody(s)).toEqual(['boom']);
  });

  it('names who drives it', () => {
    expect(drivenByLine({ code: 'elsewhere', word: '', reason: null, driver: { by: 'ui', pid: 812 } })).toBe('Driven by cohorte ui (pid 812)');
    expect(drivenByLine({ code: 'elsewhere', word: '', reason: null, driver: { by: 'terminal', pid: 9 } })).toBe('Driven by another terminal (pid 9)');
  });
});

describe('cardActions', () => {
  it('relays lead replies with the typed note', () => {
    const [reply] = cardActions('lead', 'T-1');
    expect(reply.run.mode === 'relay' && reply.run.build('  hi ')).toEqual({ verb: 'lead', ticket: 'T-1', note: 'hi' });
    expect(canRun(reply, '  ')).toBe(false);
    expect(canRun(reply, 'x')).toBe(true);
  });

  it('CP1: approve (optional note) / correct (required) / abandon is confirmed', () => {
    const [approve, correct, ab] = cardActions('cp1', 'T-1');
    expect(approve.run.mode === 'relay' && approve.run.build('')).toEqual({ verb: 'checkpoint', ticket: 'T-1', cp: 'cp1', action: 'approve' });
    expect(correct.run.mode === 'relay' && correct.run.build('fix')).toMatchObject({ action: 'correct', note: 'fix' });
    expect(canRun(approve, '')).toBe(true);
    expect(canRun(correct, '')).toBe(false);
    expect(ab.run).toEqual({ mode: 'confirm', decision: { kind: 'cp1-abandon', ticket: 'T-1' } });
  });

  it('CP2: continue / correct / reframe / abandon', () => {
    const acts = cardActions('cp2', 'T-1');
    expect(acts.map((a) => a.id)).toEqual(['continue', 'correct', 'reframe', 'abandon']);
    expect(acts[0].run.mode === 'relay' && acts[0].run.build('go')).toEqual({ verb: 'checkpoint', ticket: 'T-1', cp: 'cp2', action: 'continue', note: 'go' });
  });

  it('CP2 reframe is a person-only decision carrying the typed note (cohorte 4.2.0 refuses it from a pipe)', () => {
    const reframe = cardActions('cp2', 'T-1').find((a) => a.id === 'reframe')!;
    expect(reframe.label).toBe('Reframe…');
    expect(reframe.run.mode).toBe('confirm');
    // Cohorte refuses a reframe without words, so the note is required
    expect(reframe.note).toBe('required');
    expect(canRun(reframe, '  ')).toBe(false);
    expect(reframe.run.mode === 'confirm' && decisionFor(reframe.run, '  narrow it ')).toEqual({ kind: 'cp2-reframe', ticket: 'T-1', note: 'narrow it' });
  });

  it('decisionFor returns a fixed decision unchanged, whatever the note', () => {
    const [, , ab] = cardActions('cp1', 'T-1');
    expect(ab.run.mode === 'confirm' && decisionFor(ab.run, 'ignored')).toEqual({ kind: 'cp1-abandon', ticket: 'T-1' });
  });

  it('CP3 ships only through a confirmation, and offers no Correct (not in the contract)', () => {
    const acts = cardActions('cp3', 'T-1');
    expect(acts.map((a) => a.id)).toEqual(['approve', 'abandon']);
    expect(acts[0].run).toEqual({ mode: 'confirm', decision: { kind: 'cp3-approve', ticket: 'T-1' } });
  });

  it('every person-only decision is a confirmation, never a relay', () => {
    for (const kind of ['cp0', 'cp3', 'cp4', 'merge', 'elsewhere'] as const) {
      for (const a of cardActions(kind, 'T-1')) expect(a.run.mode).toBe('confirm');
    }
  });

  it('failed retries through autopilot; unknown kinds offer nothing', () => {
    const [retry] = cardActions('failed', 'T-1');
    expect(retry.run.mode === 'relay' && retry.run.build('')).toEqual({ verb: 'autopilot', ticket: 'T-1' });
    expect(cardActions('other', 'T-1')).toEqual([]);
    expect(takesNote(cardActions('cp3', 'T-1'))).toBe(false);
    expect(takesNote(cardActions('cp2', 'T-1'))).toBe(true);
  });
});

describe('actErrorMessage', () => {
  it('words the dedicated errors and passes the rest through', () => {
    expect(actErrorMessage({ code: 'COHORTE_DRIVEN_ELSEWHERE', message: 'm', detail: { by: 'ui', pid: 3 } })).toMatch(/cohorte ui \(pid 3\)/);
    expect(actErrorMessage({ code: 'COHORTE_PERSON_ONLY', message: 'm' })).toMatch(/confirmed by you/);
    expect(actErrorMessage({ code: 'COHORTE_CLI_FAILED', message: 'raw' })).toBe('raw');
  });
});
