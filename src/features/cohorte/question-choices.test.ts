import { describe, expect, it } from 'vitest';
import STATUS_QUESTION from '../../../src-tauri/src/cohorte/fixtures/v4.2.0/status-question.synthetic.json';
import { cardActions, canRun } from './waiting-card';
import { askedBesideChoices, choicesOf, choicesSignature, composeNote, isChosen, noteFor, pickOption, picksFor, readQuestions, type Picks } from './question-choices';

// What the core hands over as `waiting.questions`: every `waiting[].questions[]` item, verbatim
// (documents.rs `question_texts`). The fixture is SYNTHETIC — not a recorded cohorte 4.3 CP2.
const fromFixture: unknown[] = STATUS_QUESTION.waiting.flatMap((w) => w.questions);

describe('readQuestions (CL-2 FR-9)', () => {
  it('reads the synthetic CP2 question as a choice', () => {
    expect(readQuestions(fromFixture)).toEqual([
      {
        kind: 'choice',
        question: {
          question: 'Which auth provider?',
          header: 'Auth',
          multiSelect: false,
          options: [
            { label: 'OIDC', description: null },
            { label: 'Password', description: null },
          ],
        },
      },
    ]);
  });

  it('keeps descriptions and a true multiSelect only', () => {
    const [item] = readQuestions([{ question: 'Q?', options: [{ label: 'a', description: 'why' }], multiSelect: 'yes' }]);
    expect(item).toEqual({ kind: 'choice', question: { question: 'Q?', header: null, multiSelect: false, options: [{ label: 'a', description: 'why' }] } });
    const [multi] = readQuestions([{ question: 'Q?', header: 'H', options: [{ label: 'a' }], multiSelect: true }]);
    expect(multi.kind === 'choice' && multi.question.multiSelect).toBe(true);
  });

  it('falls back to today\'s text for any other shape', () => {
    expect(readQuestions(['Which db?', { question: 'Which cache?' }, { question: 'Q?', options: [] }, { question: 'Q?', options: [{ label: '' }] }, { question: 'Q?', options: ['a'] }, { options: [{ label: 'a' }] }, 7, null])).toEqual([
      { kind: 'text', text: 'Which db?' },
      { kind: 'text', text: 'Which cache?' },
      { kind: 'text', text: 'Q?' },
      { kind: 'text', text: 'Q?' },
      { kind: 'text', text: 'Q?' },
      { kind: 'text', text: '{"options":[{"label":"a"}]}' },
      { kind: 'text', text: '7' },
      { kind: 'text', text: 'null' },
    ]);
  });

  it('reads nothing from nothing', () => {
    expect(readQuestions(undefined)).toEqual([]);
    expect(readQuestions([])).toEqual([]);
  });

  it('choicesOf keeps the choices only', () => {
    expect(choicesOf(readQuestions(['x', ...fromFixture])).map((q) => q.question)).toEqual(['Which auth provider?']);
  });
});

describe('picks and the note (CL-2 FR-11)', () => {
  const qs = choicesOf(readQuestions([
    { question: 'Which auth?', header: 'Auth', options: [{ label: 'OIDC' }, { label: 'Password' }], multiSelect: false },
    { question: 'Which flags?', options: [{ label: 'a' }, { label: 'b' }], multiSelect: true },
  ]));

  it('a single-select pick replaces, a multi-select one toggles', () => {
    let p: Picks = {};
    p = pickOption(p, 0, 'OIDC', false);
    p = pickOption(p, 0, 'Password', false);
    expect(p[0]).toEqual(['Password']);
    p = pickOption(p, 1, 'a', true);
    p = pickOption(p, 1, 'b', true);
    p = pickOption(p, 1, 'a', true);
    expect(p[1]).toEqual(['b']);
    expect(isChosen(p, 1, 'b')).toBe(true);
    expect(isChosen(p, 1, 'a')).toBe(false);
  });

  it('drops a pick whose label is not an option of that question any more', () => {
    expect(composeNote({ 0: ['Gone'], 1: ['a', 'zzz'] }, qs, 'w')).toBe('a — w');
    expect(composeNote({ 5: ['OIDC'] }, qs, 'w')).toBe('w');
  });

  it('forgets the picks when the question set changes', () => {
    const sig = choicesSignature(qs);
    expect(choicesSignature(qs)).toBe(sig);
    const other = choicesOf(readQuestions([{ question: 'Another?', options: [{ label: 'OIDC' }] }]));
    expect(choicesSignature(other)).not.toBe(sig);
    expect(picksFor({ sig, picks: { 0: ['OIDC'] } }, sig)).toEqual({ 0: ['OIDC'] });
    expect(picksFor({ sig, picks: { 0: ['OIDC'] } }, choicesSignature(other))).toEqual({});
  });

  it('puts the chosen option first, the words after it', () => {
    expect(composeNote({ 0: ['OIDC'] }, qs, '  go ahead ')).toBe('OIDC — go ahead');
    expect(composeNote({ 0: ['OIDC'], 1: ['a', 'b'] }, qs, 'ok')).toBe('OIDC; a, b — ok');
    expect(composeNote({}, qs, 'just words')).toBe('just words');
    expect(composeNote({ 1: [] }, qs, 'w')).toBe('w');
  });

  it('only Continue carries the pick; Correct and Reframe send the words', () => {
    const [cont, correct, reframe] = cardActions('cp2', 'T-1');
    expect(noteFor(cont, { 0: ['OIDC'] }, qs, 'go')).toBe('OIDC — go');
    expect(noteFor(correct, { 0: ['OIDC'] }, qs, 'go')).toBe('go');
    expect(noteFor(reframe, { 0: ['OIDC'] }, qs, 'go')).toBe('go');
  });

  it('a pick with an empty note leaves Continue disabled', () => {
    const [cont] = cardActions('cp2', 'T-1');
    // the gate reads the typed words, never the composed note
    expect(canRun(cont, '')).toBe(false);
    expect(canRun(cont, '   ')).toBe(false);
    expect(canRun(cont, 'yes that one')).toBe(true);
  });
});

describe('one picker per question (CL-2 FR-10)', () => {
  const choices = choicesOf(readQuestions(fromFixture));
  const asked = (question: string) => ({ question, header: null, multiSelect: false, options: [{ label: 'x', description: null }] });

  it('drops the run record\'s copy of a question the card already shows as choices', () => {
    expect(askedBesideChoices([asked('Which auth provider?')], choices)).toBeNull();
    expect(askedBesideChoices([asked(' Which auth provider? '), asked('Which port?')], choices)).toEqual([asked('Which port?')]);
  });

  it('keeps the run questions when there are no choices, and nothing stays nothing', () => {
    expect(askedBesideChoices([asked('Q?')], [])).toEqual([asked('Q?')]);
    expect(askedBesideChoices(null, choices)).toBeNull();
  });
});
