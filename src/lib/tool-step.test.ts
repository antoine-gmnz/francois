import { describe, expect, it } from 'vitest';
import { formatStepElapsed, isFailedMeta, stepVerb, toolResultChips } from './tool-step';

// FRAN-45 (TC-4): the step thread's words — the verb a row leads with and the
// clock a running step shows on its right edge.
describe('stepVerb', () => {
  it('names the tool for every settled step', () => {
    expect(stepVerb('Read', false)).toBe('Read');
    expect(stepVerb('Bash', false)).toBe('Bash');
  });

  it('says Running while a shell command is in flight', () => {
    expect(stepVerb('Bash', true)).toBe('Running');
    expect(stepVerb('PowerShell', true)).toBe('Running');
  });

  it('keeps the tool name for any other step in flight', () => {
    expect(stepVerb('Edit', true)).toBe('Edit');
  });
});

describe('formatStepElapsed', () => {
  it('reads m:ss under an hour, minutes unpadded', () => {
    expect(formatStepElapsed(12_400)).toBe('0:12');
    expect(formatStepElapsed(724_000)).toBe('12:04');
  });

  it('reads h:mm:ss from an hour', () => {
    expect(formatStepElapsed(3_723_000)).toBe('1:02:03');
  });

  it('never goes negative when the clock is behind the block stamp', () => {
    expect(formatStepElapsed(-5_000)).toBe('0:00');
  });
});

describe('toolResultChips (design 9a: a result is chips, not a trailing sentence)', () => {
  it('has nothing to show for a call that has not landed', () => {
    expect(toolResultChips(undefined)).toEqual([]);
    expect(toolResultChips('')).toEqual([]);
  });

  it('splits a line-change meta into an added and a removed chip', () => {
    expect(toolResultChips('+88 −140')).toEqual([
      { tone: 'add', text: '+88' },
      { tone: 'del', text: '−140' },
    ]);
  });

  it('reads an ASCII minus the same as the core’s U+2212', () => {
    expect(toolResultChips('+3 -1')).toEqual([
      { tone: 'add', text: '+3' },
      { tone: 'del', text: '−1' },
    ]);
  });

  it('marks a failure red and leaves an ordinary result quiet', () => {
    expect(toolResultChips('error')).toEqual([{ tone: 'error', text: 'error' }]);
    expect(toolResultChips('14 failed')).toEqual([{ tone: 'error', text: '14 failed' }]);
    expect(toolResultChips('12 lines')).toEqual([{ tone: 'plain', text: '12 lines' }]);
    expect(toolResultChips('no matches')).toEqual([{ tone: 'plain', text: 'no matches' }]);
  });

  it('keeps a multi-part result as one chip rather than fanning it out', () => {
    expect(toolResultChips('7 matches · 3 files')).toEqual([{ tone: 'plain', text: '7 matches · 3 files' }]);
  });

  it('marks a runtime tool call that never settled cleanly as warn, not plain or error', () => {
    expect(toolResultChips('cancelled')).toEqual([{ tone: 'warn', text: 'cancelled' }]);
    expect(toolResultChips('unknown')).toEqual([{ tone: 'warn', text: 'unknown' }]);
  });

  // The warn tone belongs to the two words `runtimeToolStatusLabel` emits, and
  // it matches them WHOLE. A Claude meta is free-form (tools.rs: a Task row's
  // is the first line of the subagent's own result), so a word match inside it
  // would paint an ordinary result amber for mentioning the word.
  it('leaves a free-form Claude meta that merely contains the word quiet', () => {
    expect(toolResultChips('2 unknown symbols')).toEqual([{ tone: 'plain', text: '2 unknown symbols' }]);
    expect(toolResultChips('the run was cancelled upstream')).toEqual([
      { tone: 'plain', text: 'the run was cancelled upstream' },
    ]);
  });

  // hook-diagnostics: the core states the tone; the meta's wording no longer decides it.
  it('shows a PreToolUse hook refusal as a refused chip plus its reason, in the error tone', () => {
    expect(toolResultChips('stub-gate: DENYME is forbidden', 'hookRefusal')).toEqual([
      { tone: 'error', text: 'refused by hook', title: 'Refused by a PreToolUse hook' },
      { tone: 'reason', text: 'stub-gate: DENYME is forbidden', title: 'stub-gate: DENYME is forbidden' },
    ]);
  });

  it('keeps an explicit error tone even when the meta never says "error"', () => {
    expect(toolResultChips('denied', 'error')).toEqual([{ tone: 'error', text: 'denied' }]);
    expect(toolResultChips('error', 'error')).toEqual([{ tone: 'error', text: 'error' }]);
  });

  it('falls back to reading the meta for a block from before the tone existed', () => {
    expect(toolResultChips('error', undefined)).toEqual([{ tone: 'error', text: 'error' }]);
    // A refusal reason that reads like a failure is still the refusal.
    expect(toolResultChips('[python3 "gate.py"]: failed; blocking', 'hookRefusal')[0]).toEqual({
      tone: 'error',
      text: 'refused by hook',
      title: 'Refused by a PreToolUse hook',
    });
  });
});

describe('isFailedMeta', () => {
  it('knows the whole metas the runtimes write for a failure, and no word inside a sentence', () => {
    expect(['error', 'failed', 'exit 1', 'exit -9'].map(isFailedMeta)).toEqual([true, true, true, true]);
    expect(['done', '12 lines', 'exit 0', 'fixed the failed test'].map(isFailedMeta)).toEqual([false, false, false, false]);
  });
});
