import { describe, expect, it } from 'vitest';
import { featureState } from './cohorte.testutil';
import { actErrorMessage, answeredAtTerminal, askLine, buttonKind, canRun, cardActions, cardHeading, cardKind, cardReason, confirmHintBefore, decisionFor, drivenByLine, noteRule, orderActions, permissionCommand, phaseNote, questionText, splitReason, takesNote, terminalCommand, waitingAge } from './waiting-card';

const cp = (kind: 'cp0' | 'cp1' | 'cp2' | 'cp3', code: 'checkpoint' | 'person' = 'checkpoint') =>
  featureState({ code, word: 'checkpoint' }, { phase: kind, checkpoint: { kind, reason: 'why', openedAt: 'x' } });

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

  it('reads the words the CLI really sends (fixtures: code 2, waiting "cp2" / "framing")', () => {
    expect(cardKind(featureState({ code: 'checkpoint', word: 'cp2', reason: 'Which auth provider?' }, { phase: 'cp2' }))).toBe('cp2');
    // exit 0 with the word `framing`: nothing waits on the person
    expect(cardKind(featureState({ code: 'none', word: 'framing' }))).toBe('none');
    expect(cardKind(featureState({ code: 'elsewhere', word: 'elsewhere', reason: 'driven by another process (pid 65712)' }))).toBe('elsewhere');
  });

  it('falls back to the word, then the phase, then `other`', () => {
    expect(cardKind(featureState({ code: 'checkpoint', word: 'CP1' }))).toBe('cp1');
    expect(cardKind(featureState({ code: 'person', word: 'merge' }))).toBe('merge');
    expect(cardKind(featureState({ code: 'person', word: 'x' }, { phase: 'merging' }))).toBe('merge');
    expect(cardKind(featureState({ code: 'person', word: 'x' }, { phase: 'closing' }))).toBe('other');
    expect(cardKind(featureState({ code: 'person', word: 'x' }))).toBe('other');
  });
});

describe('labels and body', () => {
  it('heads each kind in plain words with its state icon (CL-1 FR-1)', () => {
    expect(cardHeading('lead')).toEqual({ label: 'The lead asks', icon: 'question' });
    expect(cardHeading('cp1')).toEqual({ label: 'Checkpoint 1 · the plan', icon: 'approval' });
    expect(cardHeading('cp2')).toEqual({ label: 'Checkpoint 2 · a question', icon: 'question' });
    expect(cardHeading('cp3').icon).toBe('approval');
    expect(cardHeading('merge')).toEqual({ label: 'Ready to merge', icon: 'approval' });
    expect(cardHeading('elsewhere')).toEqual({ label: 'Driven elsewhere', icon: 'idle' });
    expect(cardHeading('failed')).toEqual({ label: 'Failed', icon: 'failed' });
    for (const k of ['cp0', 'other', 'none'] as const) expect(cardHeading(k).label).not.toMatch(/WAITING|[A-Z]{4}/);
  });

  it('words the roster ask', () => {
    expect(askLine(featureState({ code: 'question', word: 'question' }))).toBe('T-42 · CP2 question');
    expect(askLine(cp('cp3'))).toBe('T-42 · CP3');
  });

  it('words any question as text', () => {
    expect(['Which db?', { question: 'Which cache?' }, { x: 1 }].map(questionText)).toEqual(['Which db?', 'Which cache?', '{"x":1}']);
    expect(questionText(7)).toBe('7');
  });

  it('names who drives it', () => {
    expect(drivenByLine({ code: 'elsewhere', word: '', reason: null, driver: { by: 'ui', pid: 812 } })).toBe('Driven by another app (pid 812)');
    expect(drivenByLine({ code: 'elsewhere', word: '', reason: null, driver: { by: 'terminal', pid: 9 } })).toBe('Driven by another terminal (pid 9)');
  });
});

describe('a lead that was cut short', () => {
  it('says so in words, and leaves any other reason alone', () => {
    expect(cardReason(featureState({ code: 'lead', reason: 'the lead run stopped' }))).toBe('The lead stopped before it finished. Reply to start it again.');
    expect(cardReason(featureState({ code: 'lead', reason: 'the lead run failed: no credit' }))).toBe('the lead run failed: no credit');
  });

  it('is restarted by a verb that runs it in the foreground', () => {
    expect(permissionCommand('T-1', '/r')).toBe('cohorte lead T-1 --note "Try that again" --project /r');
    expect(noteRule('lead', { permission: true })).toMatch(/cannot give the permission/);
  });
});

describe('cardActions', () => {
  it('relays lead replies with the typed note', () => {
    const [reply] = cardActions('lead', 'T-1');
    expect(reply.run.mode === 'relay' && reply.run.build('  hi ')).toEqual({ verb: 'lead', ticket: 'T-1', note: 'hi' });
    expect(canRun(reply, '  ')).toBe(false);
    expect(canRun(reply, 'x')).toBe(true);
  });

  it('CP1: approve and correct both need the words (Cohorte records them) / abandon is confirmed', () => {
    const [approve, correct, ab] = cardActions('cp1', 'T-1');
    expect(approve.run.mode === 'relay' && approve.run.build('go')).toEqual({ verb: 'checkpoint', ticket: 'T-1', cp: 'cp1', action: 'approve', note: 'go' });
    expect(correct.run.mode === 'relay' && correct.run.build('fix')).toMatchObject({ action: 'correct', note: 'fix' });
    expect(canRun(approve, '')).toBe(false);
    expect(canRun(approve, 'looks right')).toBe(true);
    expect(canRun(correct, '')).toBe(false);
    expect(ab.run).toEqual({ mode: 'confirm', decision: { kind: 'cp1-abandon', ticket: 'T-1' } });
  });

  it('CP2: continue / correct / reframe / abandon', () => {
    const acts = cardActions('cp2', 'T-1');
    expect(acts.map((a) => a.id)).toEqual(['continue', 'correct', 'reframe', 'abandon']);
    expect(acts[0].run.mode === 'relay' && acts[0].run.build('go')).toEqual({ verb: 'checkpoint', ticket: 'T-1', cp: 'cp2', action: 'continue', note: 'go' });
    expect(canRun(acts[0], ' ')).toBe(false);
  });

  it('CP2 reframe is a person-only decision carrying the typed note (cohorte refuses it from a pipe)', () => {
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
    for (const kind of ['cp0', 'cp3', 'elsewhere'] as const) {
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
    expect(actErrorMessage({ code: 'COHORTE_DRIVEN_ELSEWHERE', message: 'm', detail: { by: 'ui', pid: 3 } })).toMatch(/another app \(pid 3\)/);
    expect(actErrorMessage({ code: 'COHORTE_PERSON_ONLY', message: 'm' })).toMatch(/confirmed by you/);
    expect(actErrorMessage({ code: 'COHORTE_CLI_FAILED', message: 'raw' })).toBe('raw');
  });
});

describe('a CP2 question Cohorte answers only at a terminal', () => {
  // the prose cohorte writes beside the field: on its own it decides nothing
  const REASON =
    'fix asks: Should the export require the admin role? — a security question is answered only at the terminal that runs it: run `cohorte autopilot export-csv` in a terminal';
  const parked = (reason: string | null, cpReason: string | null = reason) =>
    featureState(
      { code: 'checkpoint', word: 'cp2', reason, questions: [] },
      { ticketId: 'export-csv', phase: 'cp2', checkpoint: { kind: 'cp2', reason: cpReason, openedAt: '2026-12-07T14:36:36.881Z' } },
    );

  it('is not guessed from the prose, nor outside CP2', () => {
    expect(answeredAtTerminal(parked(REASON))).toBe(false);
    expect(answeredAtTerminal(parked('Which auth provider?'))).toBe(false);
    expect(answeredAtTerminal(parked(null))).toBe(false);
    expect(answeredAtTerminal(featureState({ code: 'lead', word: 'lead', reason: REASON }))).toBe(false);
    expect(answeredAtTerminal(featureState({ code: 'error', word: 'failed', reason: REASON }))).toBe(false);
  });

  it('reads `answerAt: "terminal"`, whatever the prose says', () => {
    expect(answeredAtTerminal(featureState(
      { code: 'checkpoint', word: 'cp2', reason: 'Should the export require the admin role?', answerAt: 'terminal' },
      { phase: 'cp2', checkpoint: { kind: 'cp2', reason: null, openedAt: 'x' } },
    ))).toBe(true);
    expect(answeredAtTerminal(featureState({ code: 'checkpoint', word: 'cp2', reason: null, answerAt: 'terminal' }, { phase: 'cp2' }))).toBe(true);
    // still a CP2-only notion
    expect(answeredAtTerminal(featureState({ code: 'lead', word: 'lead', reason: null, answerAt: 'terminal' }))).toBe(false);
  });

  it('drops Continue (it re-parks forever) and keeps Correct and Abandon', () => {
    const acts = cardActions('cp2', 'export-csv', { answeredAtTerminal: true });
    expect(acts.map((a) => a.id)).not.toContain('continue');
    expect(acts.map((a) => a.id)).toEqual(expect.arrayContaining(['correct', 'abandon']));
    expect(cardActions('cp2', 'export-csv').map((a) => a.id)).toEqual(['continue', 'correct', 'reframe', 'abandon']);
    expect(cardActions('cp2', 'export-csv', { answeredAtTerminal: false }).map((a) => a.id)).toEqual(['continue', 'correct', 'reframe', 'abandon']);
  });

  it('names the exact command to run, with the project', () => {
    expect(terminalCommand('export-csv', '/repo/app')).toBe('cohorte autopilot export-csv --project /repo/app');
    expect(terminalCommand('export-csv', '/Users/me/My Repo')).toBe('cohorte autopilot export-csv --project "/Users/me/My Repo"');
    expect(terminalCommand('x', "/a/it's $HOME")).toBe(`cohorte autopilot x --project '/a/it'\\''s $HOME'`);
  });
});

describe('phaseNote (CL-1 FR-1)', () => {
  it('shows the phase in grey unless it only repeats the checkpoint', () => {
    expect(phaseNote('framing')).toBe('framing');
    expect(phaseNote('freezing')).toBe('freezing');
    expect(phaseNote('cp2')).toBeNull();
    expect(phaseNote('')).toBeNull();
  });
});

describe('splitReason (CL-1 FR-2)', () => {
  it('takes the first question as the title and the rest as context', () => {
    expect(
      splitReason('Should the reminder go out by SMS, by email, or both? The ticket says "notify patients". SMS needs a provider.'),
    ).toEqual({ title: 'Should the reminder go out by SMS, by email, or both?', context: 'The ticket says "notify patients". SMS needs a provider.' });
  });

  it('prefers the first question over an earlier statement', () => {
    expect(splitReason('Two providers fit. Which one? Both cost money.')).toEqual({ title: 'Which one?', context: 'Two providers fit. Both cost money.' });
  });

  it('takes the first sentence when nothing is asked', () => {
    expect(splitReason('The plan is ready. The lead froze its framing into a spec.')).toEqual({
      title: 'The plan is ready.',
      context: 'The lead froze its framing into a spec.',
    });
  });

  it('a single sentence has no context', () => {
    expect(splitReason('Which auth provider?')).toEqual({ title: 'Which auth provider?', context: null });
    expect(splitReason('  no sentence end here  ')).toEqual({ title: 'no sentence end here', context: null });
  });

  it('empty text gives nothing', () => {
    expect(splitReason('')).toEqual({ title: '', context: null });
    expect(splitReason('   ')).toEqual({ title: '', context: null });
    expect(splitReason(null)).toEqual({ title: '', context: null });
  });

  it('reads the reason cohorte writes for a terminal-only question', () => {
    const REASON =
      'fix asks: Should the export require the admin role? — a security question is answered only at the terminal that runs it: run `cohorte autopilot export-csv` in a terminal';
    expect(splitReason(REASON)).toEqual({
      title: 'Should the export require the admin role?',
      context: 'a security question is answered only at the terminal that runs it: run `cohorte autopilot export-csv` in a terminal',
    });
  });

  it('treats a line break as a boundary and keeps the context\'s lines', () => {
    expect(splitReason('Three decisions taken\nChannel: email\nScheduler: node-cron')).toEqual({
      title: 'Three decisions taken',
      context: 'Channel: email\nScheduler: node-cron',
    });
  });

  it('does not cut inside a number or a path', () => {
    expect(splitReason('Bump to 4.3.0 first? See src/a.ts.').title).toBe('Bump to 4.3.0 first?');
  });
});

describe('the answer zone (CL-1 FR-4/5/7)', () => {
  it('states the note rule for the kinds that take one', () => {
    expect(noteRule('lead')).toBe('Required — the lead reads it as-is');
    expect(noteRule('cp1')).toMatch(/^Required for Approve and for Correct/);
    expect(noteRule('cp2', { choices: true })).toMatch(/^Required — the chosen option is sent first/);
    // nothing to pick (a text question, or the terminal-only variant): no promise about an option
    expect(noteRule('cp2')).toBe('Required — Cohorte records your words');
    expect(noteRule('cp3')).toBeNull();
  });

  it('answers in violet: the primary action of a waiting kind is `attention`', () => {
    for (const kind of ['lead', 'cp0', 'cp1', 'cp2', 'cp3', 'merge'] as const) {
      const [first] = cardActions(kind, 'T-1');
      expect(buttonKind(kind, first)).toBe('attention');
    }
    const [retry] = cardActions('failed', 'T-1');
    expect(buttonKind('failed', retry)).toBe('primary');
    const [, correct, abandon] = cardActions('cp1', 'T-1');
    expect(buttonKind('cp1', correct)).toBe('secondary');
    expect(buttonKind('cp1', abandon)).toBe('danger');
  });

  it('lays the buttons out with the answer last (rightmost): confirms, then relays, then the primary', () => {
    expect(orderActions(cardActions('cp2', 'T-1')).map((a) => a.id)).toEqual(['reframe', 'abandon', 'correct', 'continue']);
    expect(orderActions(cardActions('cp1', 'T-1')).map((a) => a.id)).toEqual(['abandon', 'correct', 'approve']);
    expect(orderActions(cardActions('cp3', 'T-1')).map((a) => a.id)).toEqual(['abandon', 'approve']);
    expect(orderActions(cardActions('lead', 'T-1')).map((a) => a.id)).toEqual(['reply']);
  });

  it('puts the yes hint before the first confirm button, and only when there is one', () => {
    expect(confirmHintBefore(orderActions(cardActions('cp2', 'T-1')))).toBe('reframe');
    expect(confirmHintBefore(orderActions(cardActions('cp3', 'T-1')))).toBe('abandon');
    expect(confirmHintBefore(cardActions('cp2', 'T-1'))).toBe('reframe');
    expect(confirmHintBefore(cardActions('cp3', 'T-1'))).toBe('approve');
    expect(confirmHintBefore(cardActions('lead', 'T-1'))).toBeNull();
    expect(confirmHintBefore([])).toBeNull();
  });
});

describe('waitingAge (CL-1 FR-6)', () => {
  const at = (openedAt: string) => featureState({ code: 'checkpoint', word: 'cp1' }, { checkpoint: { kind: 'cp1', reason: null, openedAt } });
  const T0 = Date.parse('2026-12-11T10:00:00Z');

  it('counts from the checkpoint opening', () => {
    expect(waitingAge(at('2026-12-11T10:00:00Z'), T0 + 20_000)).toBe('waiting 20s');
    expect(waitingAge(at('2026-12-11T10:00:00Z'), T0 + 6 * 60_000 + 5_000)).toBe('waiting 6m');
    expect(waitingAge(at('2026-12-11T10:00:00Z'), T0 + 3 * 3_600_000)).toBe('waiting 3h');
    expect(waitingAge(at('2026-12-11T10:00:00Z'), T0 + 50 * 3_600_000)).toBe('waiting 2d');
  });

  it('is hidden without a date', () => {
    expect(waitingAge(featureState({ code: 'lead' }), T0)).toBeNull();
    expect(waitingAge(at('x'), T0)).toBeNull();
  });
});

describe('cohorte-run: a dead driver, a merge', () => {
  const lost = featureState({ code: 'lost', word: 'lost', reason: 'the process driving it (pid 5654) died — cohorte autopilot T-42 resumes it' });
  it('offers one way out: Recover, which hands the feature back to Cohorte', () => {
    expect(cardKind(lost)).toBe('lost');
    expect(cardHeading('lost')).toEqual({ label: 'The driver stopped', icon: 'failed' });
    expect(askLine(lost)).toBe('T-42 · driver stopped');
    const [a, ...rest] = cardActions('lost', 'T-42');
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ label: 'Recover', tier: 'primary', note: 'none' });
    expect(a.run.mode === 'relay' && a.run.build('')).toEqual({ verb: 'autopilot', ticket: 'T-42' });
    expect(buttonKind('lost', a)).toBe('attention');
  });

  it('a merge done on GitHub is reported to Cohorte, never typed as a merge', () => {
    const acts = cardActions('merge', 'T-42');
    expect(acts.map((x) => [x.id, x.run.mode])).toEqual([['merge', 'confirm'], ['merged', 'relay']]);
    const seen = acts[1];
    expect(seen.label).toBe('I merged it on GitHub');
    expect(seen.run.mode === 'relay' && seen.run.build('')).toEqual({ verb: 'autopilot', ticket: 'T-42' });
  });
});
