// FRAN-50 (TC-9): the streaming body splits into a settled half (parsed once
// per paragraph) and a live tail, and the newest text of a leaf mounts as its
// own keyed chunk so it can fade once.
import { describe, expect, it } from 'vitest';
import { advanceStreamCuts, initialStreamCuts, streamSegments, streamSplitIndex, type StreamCuts } from './stream-fade';

describe('streamSplitIndex', () => {
  it('one block is all tail', () => {
    expect(streamSplitIndex('')).toBe(0);
    expect(streamSplitIndex('Hello wor')).toBe(0);
    expect(streamSplitIndex('line one\nline two')).toBe(0);
  });

  it('splits at the start of the last block after a blank line', () => {
    const text = 'First para.\n\nSecond para.\n\nThird is stre';
    expect(text.slice(streamSplitIndex(text))).toBe('Third is stre');
  });

  it('a trailing blank line does not split yet (the next block has not started)', () => {
    const text = 'First para.\n\n';
    expect(streamSplitIndex(text)).toBe(0);
  });

  it('never splits inside a fenced code block, and an open fence is tail', () => {
    const text = 'Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;';
    expect(text.slice(streamSplitIndex(text))).toBe('```ts\nconst a = 1;\n\nconst b = 2;');
  });

  it('splits after a closed fence', () => {
    const text = 'Intro.\n\n```\na\n\nb\n```\n\nAfter';
    expect(text.slice(streamSplitIndex(text))).toBe('After');
  });

  it('a tilde fence is closed only by tildes', () => {
    const text = '~~~\n```\n\nx\n~~~\n\nDone';
    expect(text.slice(streamSplitIndex(text))).toBe('Done');
  });

  it('an indented continuation after a blank is not a new block', () => {
    const text = '- item\n\n  more of the item';
    expect(streamSplitIndex(text)).toBe(0);
  });
});

describe('stream cuts', () => {
  const run = (values: string[]): StreamCuts =>
    values.slice(1).reduce((c, v) => advanceStreamCuts(c, v), initialStreamCuts(values[0]!));

  it('a leaf first seen mid-stream fades nothing', () => {
    expect(streamSegments(initialStreamCuts('restored text'))).toEqual({ head: 'restored text', chunks: [] });
  });

  it('each extension becomes a chunk keyed by where it starts', () => {
    const cuts = run(['Hel', 'Hello', 'Hello wor']);
    expect(streamSegments(cuts)).toEqual({
      head: 'Hel',
      chunks: [
        { start: 3, text: 'lo' },
        { start: 5, text: ' wor' },
      ],
    });
  });

  it('the same value is a no-op (StrictMode double render)', () => {
    const cuts = run(['a', 'ab']);
    expect(advanceStreamCuts(cuts, 'ab')).toBe(cuts);
  });

  it('a rewrite that is not an extension resets to plain text', () => {
    const cuts = run(['**bo', '**bold', 'bold']);
    expect(streamSegments(cuts)).toEqual({ head: 'bold', chunks: [] });
  });

  it('keeps only the recent chunks live; older ones fold into the head', () => {
    const values = ['a', 'ab', 'abc', 'abcd', 'abcde'];
    const cuts = values.slice(1).reduce((c, v) => advanceStreamCuts(c, v, 2), initialStreamCuts('a'));
    expect(streamSegments(cuts)).toEqual({
      head: 'abc',
      chunks: [
        { start: 3, text: 'd' },
        { start: 4, text: 'e' },
      ],
    });
  });

  it('an empty first value does not count as a prefix', () => {
    expect(streamSegments(run(['', 'Hi']))).toEqual({ head: 'Hi', chunks: [] });
  });
});
