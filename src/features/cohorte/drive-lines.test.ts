// FRAN-78 (CL-3): the drive's tail read line by line — typed by prefix, nothing lost.
import { afterEach, describe, expect, it, vi } from 'vitest';
import framing from '../../../src-tauri/src/cohorte/fixtures/v1.0.1/status-framing.json';
import noControl from '../../../src-tauri/src/cohorte/fixtures/v1.0.1/status-no-control.json';
import { compactLines, parseDriveLine, parseDriveTail, parseTailMode, speakerHue, TAIL_MODE_KEY } from './drive-lines';

const FIXTURE_TAILS: [string, string[]][] = [
  ['status-framing', framing.drive.tail],
  ['status-no-control', noControl.drive.tail],
];

describe('parseDriveTail — the fixtures', () => {
  it.each(FIXTURE_TAILS)('%s: every non-blank line survives, in order, with its exact raw text', (_, tail) => {
    const lines = parseDriveTail(tail);
    expect(lines.map((l) => l.raw)).toEqual(tail.filter((l) => l.trim() !== ''));
  });

  it('a header without --no-interactive / --project, then an error line', () => {
    const [head] = parseDriveTail(framing.drive.tail);
    expect(head).toMatchObject({ kind: 'header', verb: 'take', args: 'export-csv', at: '2026-12-14T14:17:19.138Z' });
    const err = parseDriveLine('error: only a backlog ticket can be taken (this one is validate)');
    expect(err).toMatchObject({ kind: 'error', text: 'only a backlog ticket can be taken (this one is validate)' });
  });

  it('header, plain line, speaker, step, and an indented speaker line that is a decision', () => {
    const lines = parseDriveTail(noControl.drive.tail);
    expect(lines.map((l) => l.kind)).toEqual(['header', 'plain', 'speaker', 'step', 'speaker', 'plain', 'step']);
    expect(lines[0]).toMatchObject({ verb: 'checkpoint', args: 'remind-patients approve --note=go', at: '2026-12-14T14:17:31.073Z' });
    expect(lines[1]).toMatchObject({ text: 'CP1 · approve — the lead freezes the spec, then the autopilot runs' });
    expect(lines[2]).toMatchObject({ who: 'lead', text: 'Frozen.', decision: null });
    expect(lines[3]).toMatchObject({ name: 'build', model: 'sonnet' });
    expect(lines[4]).toMatchObject({
      who: 'decider',
      decision: { question: 'Which validation library?', answer: 'zod (Recommended)', source: 'spec §5' },
    });
  });
});

describe('parseDriveLine — each prefix', () => {
  it('header: drops --project <v>, --project=<v> and --no-interactive; keeps the rest', () => {
    expect(parseDriveLine('# cohorte autopilot x --project=/a/b --no-interactive — 2026-12-07T17:10:00Z')).toMatchObject({ kind: 'header', verb: 'autopilot', args: 'x', at: '2026-12-07T17:10:00Z' });
    expect(parseDriveLine('# cohorte take y --project .')).toMatchObject({ kind: 'header', verb: 'take', args: 'y', at: null });
  });

  it('step: the model is optional', () => {
    expect(parseDriveLine('▶ review · opus')).toMatchObject({ kind: 'step', name: 'review', model: 'opus' });
    expect(parseDriveLine('▶ fix')).toMatchObject({ kind: 'step', name: 'fix', model: null });
  });

  it('error: wins over the speaker shape', () => {
    expect(parseDriveLine('error: npm test failed')).toMatchObject({ kind: 'error', text: 'npm test failed' });
  });

  it('decision: source is the last trailing parenthesis, optional, never "(Recommended)"', () => {
    expect(parseDriveLine('Time zone? → the clinic’s, from settings (spec §2)')).toMatchObject({ kind: 'decision', question: 'Time zone?', answer: 'the clinic’s, from settings', source: 'spec §2' });
    expect(parseDriveLine('Which lib? → zod (Recommended)')).toMatchObject({ kind: 'decision', answer: 'zod (Recommended)', source: null });
    expect(parseDriveLine('Which lib? → yup')).toMatchObject({ kind: 'decision', answer: 'yup', source: null });
  });

  it('unknown lines stay plain, untouched', () => {
    for (const raw of ['https://example.com/x', 'C:\\Users\\me: ok', 'Note: capitalised', '  just text  ', '#not a header', '# cohorte']) {
      expect(parseDriveLine(raw)).toEqual({ kind: 'plain', raw, text: raw.trim() });
    }
  });

  it('blank lines are dropped from the tail', () => {
    expect(parseDriveTail(['', '   ', 'a'])).toEqual([{ kind: 'plain', raw: 'a', text: 'a' }]);
  });
});

describe('compactLines', () => {
  it('keeps the last three readable lines (blanks already gone)', () => {
    const lines = compactLines(parseDriveTail(noControl.drive.tail));
    expect(lines.map((l) => l.kind)).toEqual(['speaker', 'plain', 'step']);
    expect(compactLines(parseDriveTail(['# cohorte lead T-1', 'a']))).toHaveLength(1); // the header is the caption
  });
});

describe('speakerHue', () => {
  it('is stable per name and always one of the hue tokens', () => {
    expect(speakerHue('lead')).toBe(speakerHue('lead'));
    expect(speakerHue('decider')).not.toBe(speakerHue('lead'));
    for (const n of ['lead', 'decider', 'reviewer', 'x', 'build-agent']) expect(['purple', 'teal', 'blue', 'slate', 'clay', 'purple-soft']).toContain(speakerHue(n));
  });
});

describe('tail mode (Readable | Raw)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parses only the two modes', () => {
    expect(parseTailMode('raw')).toBe('raw');
    expect(parseTailMode('readable')).toBe('readable');
    expect(parseTailMode('Raw')).toBeNull();
    expect(parseTailMode(null)).toBeNull();
  });

  it('remembers the choice across a reload', async () => {
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => (store[k] = v) });
    vi.resetModules();
    const first = (await import('./drive-lines')).useTailModeStore;
    expect(first.getState().mode).toBe('readable');
    first.getState().setMode('raw');
    expect(store[TAIL_MODE_KEY]).toBe('raw');
    vi.resetModules();
    expect((await import('./drive-lines')).useTailModeStore.getState().mode).toBe('raw');
  });
});
