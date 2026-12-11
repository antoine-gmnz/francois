// FRAN-60 (TC-12, Figma T2 · Transcript / Focus + Folding rules): the pure
// fold of one turn's blocks into what Focus shows and what it folds.

import { describe, expect, it } from 'vitest';
import type { RuntimeToolCall } from '../../../contract/common';
import {
  classifyToolStart,
  type AssistantConversationBlock,
  type SubagentConversationBlock,
  type ThinkingConversationBlock,
  type ToolConversationBlock,
} from '../../../contract/conversation-view';
import {
  DEFAULT_DENSITY,
  MAX_WORK_DOTS,
  firstErrorLine,
  foldTurn,
  workSummaryParts,
  type FoldOptions,
  type FoldSegment,
} from './transcript-fold';
import { compactBlocks } from './tool-runs';
import type { TurnBlock } from './transcript-turns';

// ---------- fixtures ----------

function tool(blockId: string, name: string, summary: string, meta?: string, extra: Partial<ToolConversationBlock> = {}): ToolConversationBlock {
  const started = classifyToolStart(name, summary, blockId);
  if (started.kind !== 'tool') throw new Error('expected a tool block');
  return { ...started, isStreaming: meta === undefined, ...(meta !== undefined ? { meta } : {}), ...extra };
}
const live = (id: string, name: string, summary: string) => tool(id, name, summary);
const prose = (blockId: string, text = 'words', at?: number): AssistantConversationBlock => ({
  kind: 'assistant',
  blockId,
  isStreaming: false,
  glyph: '●',
  glyphColor: '#c3f53f',
  bodyColor: '#c3c9d4',
  text,
  ...(at !== undefined ? { at } : {}),
} as AssistantConversationBlock);
const thought = (blockId: string, at?: number, isStreaming = false): ThinkingConversationBlock => ({
  kind: 'thinking',
  blockId,
  isStreaming,
  text: isStreaming ? '' : 'hmm',
  ...(at !== undefined ? { at } : {}),
});
const subagent = (blockId: string): SubagentConversationBlock => ({
  kind: 'subagent',
  blockId,
  isStreaming: true,
  glyph: '⇉',
  glyphColor: '#b39ede',
  bodyColor: '#c3c9d4',
  agentName: 'test-writer',
});
function runtime(overrides: Partial<RuntimeToolCall>): RuntimeToolCall {
  return { id: 'c', name: 'Bash', status: 'succeeded', inputText: '', outputText: '', inputTruncated: false, outputTruncated: false, ...overrides };
}

const opts = (o: Partial<FoldOptions> = {}): FoldOptions => ({ live: false, now: 0, ...o });
/** The segments as a compact shape string: block ids, `[work:n]` for the line. */
function shape(segments: FoldSegment[]): string[] {
  return segments.map((s) => (s.kind === 'work' ? `[work:${s.steps.length}]` : s.block.blockId));
}
function workOf(segments: FoldSegment[]) {
  const w = segments.find((s) => s.kind === 'work');
  if (w === undefined || w.kind !== 'work') throw new Error('expected a work line');
  return w;
}

// ---------- density ----------

describe('foldTurn — density', () => {
  it('defaults to Focus', () => {
    expect(DEFAULT_DENSITY).toBe('focus');
    const out = foldTurn([tool('r', 'Read', 'a.ts', '3 lines'), prose('p')], opts());
    expect(out.summary).not.toBeNull();
  });

  it('Detailed returns every block in order with no work line (today’s layout)', () => {
    const blocks: TurnBlock[] = [thought('th', 1), tool('r', 'Read', 'a.ts', '3 lines'), prose('p')];
    const out = foldTurn(blocks, opts({ density: 'detailed' }));
    expect(shape(out.segments)).toEqual(['th', 'r', 'p']);
    expect(out.summary).toBeNull();
    expect(out.segments.map((s) => (s.kind === 'block' ? s.index : -1))).toEqual([0, 1, 2]);
  });
});

// ---------- what folds, what stays ----------

describe('foldTurn — Focus folding rules', () => {
  it('folds settled steps and thinking into ONE work line; prose stays', () => {
    const blocks: TurnBlock[] = [
      thought('th', 1000),
      tool('r', 'Read', 'a.ts', '3 lines'),
      prose('p1'),
      tool('e', 'Edit', 'a.ts', '+3 −1'),
      prose('p2'),
    ];
    const out = foldTurn(blocks, opts());
    // anchored at the last folded step: the answer reads under it.
    expect(shape(out.segments)).toEqual(['p1', '[work:3]', 'p2']);
  });

  it('a 30-step live turn holds in three lines (work, live step, subagents) plus prose', () => {
    const blocks: TurnBlock[] = [];
    for (let i = 0; i < 30; i++) {
      if (i % 5 === 0) blocks.push(prose(`p${i}`));
      if (i % 7 === 0) blocks.push(thought(`th${i}`, i));
      blocks.push(tool(`t${i}`, i % 2 ? 'Read' : 'Bash', `f${i}`, '1 lines'));
    }
    blocks.push(live('now', 'Bash', 'npm test'));
    blocks.push(subagent('sub'));
    const out = foldTurn(blocks, opts({ live: true, now: 100 }));
    const nonProse = out.segments.filter((s) => s.kind === 'work' || s.block.kind !== 'assistant');
    expect(nonProse.map((s) => (s.kind === 'work' ? 'work' : s.block.blockId))).toEqual(['work', 'now', 'sub']);
    expect(out.summary!.steps).toBe(30 + 5); // 30 tools + 5 thoughts
  });

  it('anchors the work line right before the live step', () => {
    const blocks: TurnBlock[] = [tool('r', 'Read', 'a.ts', '3 lines'), prose('p'), live('now', 'Bash', 'npm test')];
    expect(shape(foldTurn(blocks, opts({ live: true })).segments)).toEqual(['p', '[work:1]', 'now']);
  });

  it('keeps the live step, live thinking, subagents and prose visible', () => {
    const blocks: TurnBlock[] = [prose('p'), thought('th', undefined, true), subagent('s'), live('now', 'Read', 'b.ts')];
    const out = foldTurn(blocks, opts({ live: true }));
    expect(shape(out.segments)).toEqual(['p', 'th', 's', 'now']);
    expect(out.summary).toBeNull();
  });

  it('never folds a failed step — error tone, hook refusal, plain `error` meta, runtime failure', () => {
    const blocks: TurnBlock[] = [
      tool('ok', 'Read', 'a.ts', '3 lines'),
      tool('e1', 'Bash', 'npm test', 'error', { tone: 'error' }),
      tool('e2', 'Bash', 'rm -rf', 'blocked', { tone: 'hookRefusal' }),
      tool('e3', 'Bash', 'old', 'error'),
      tool('e4', 'Bash', 'pi', 'failed', { execution: runtime({ status: 'failed' }) }),
    ];
    const out = foldTurn(blocks, opts());
    expect(shape(out.segments)).toEqual(['[work:1]', 'e1', 'e2', 'e3', 'e4']);
    expect(out.segments.filter((s) => s.kind === 'block').every((s) => s.kind === 'block' && s.failed)).toBe(true);
  });

  it('never folds a Codex / Grok failure, which carries no tone', () => {
    const blocks: TurnBlock[] = [
      tool('c1', 'Bash', 'npm test', 'exit 1'),
      tool('c2', 'Edit', 'a.ts', 'failed'),
      tool('ok', 'Bash', 'ls', 'exit 0'),
      tool('ok2', 'WebFetch', 'x', 'the build failed twice, then passed'),
    ];
    expect(shape(foldTurn(blocks, opts()).segments)).toEqual(['c1', 'c2', '[work:2]']);
  });

  it('folds a cancelled runtime call (not an error)', () => {
    const out = foldTurn([tool('c', 'Bash', 'x', 'cancelled', { execution: runtime({ status: 'cancelled' }) })], opts());
    expect(shape(out.segments)).toEqual(['[work:1]']);
  });

  it('keeps the ids the caller holds out — the latest plan card, an orchestrator override', () => {
    const blocks: TurnBlock[] = [tool('plan', 'TodoWrite', '3 steps', '3 steps'), tool('r', 'Read', 'a.ts', '1 lines')];
    const out = foldTurn(blocks, opts({ keep: new Set(['plan']) }));
    expect(shape(out.segments)).toEqual(['plan', '[work:1]']);
  });

  it('keeps a step the user opened (pinned) where it is, even once it settles', () => {
    const blocks: TurnBlock[] = [tool('r', 'Read', 'a.ts', '1 lines'), tool('x', 'Bash', 'npm test', '12 lines')];
    const out = foldTurn(blocks, opts({ pinned: new Set(['x']) }));
    expect(shape(out.segments)).toEqual(['[work:1]', 'x']);
  });

  it('carries each folded block’s index into the turn (thinking durations read it)', () => {
    const blocks: TurnBlock[] = [prose('p'), thought('th', 1), tool('r', 'Read', 'a.ts', '1 lines', { at: 7001 })];
    const w = workOf(foldTurn(blocks, opts()).segments);
    expect(w.steps.map((s) => s.index)).toEqual([1, 2]);
  });
});

// ---------- the summary ----------

describe('foldTurn — work summary', () => {
  it('counts reads and edits by distinct file, commands by call, and sums the delta', () => {
    const blocks: TurnBlock[] = [
      tool('r1', 'Read', 'a.ts', '3 lines'),
      tool('r2', 'Read', 'a.ts', '3 lines'),
      tool('e1', 'Edit', 'a.ts', '+40 −20'),
      tool('e2', 'Write', 'b.ts', '+5 −5'),
      tool('e3', 'MultiEdit', 'a.ts', '+0 −0'),
      tool('b1', 'Bash', 'npm test', '10 lines'),
      tool('b2', 'PowerShell', 'ls', '2 lines'),
      tool('b3', 'Bash', 'git status', '1 lines'),
      tool('g', 'Grep', 'foo', 'no matches'),
      tool('w', 'WebFetch', 'https://x', 'done'),
    ];
    const s = foldTurn(blocks, opts()).summary!;
    expect(s).toMatchObject({ steps: 10, reads: 1, edits: 2, commands: 3, searches: 1, others: 1, added: 45, removed: 25 });
  });

  it('counts every call a compacted run stands for', () => {
    const merged = compactBlocks([
      tool('b1', 'Bash', 'npm test', '1 lines'),
      tool('b2', 'Bash', 'npm test', '1 lines'),
      tool('b3', 'Bash', 'npm test', '1 lines'),
    ]) as TurnBlock[];
    expect(merged).toHaveLength(1);
    const s = foldTurn(merged, opts()).summary!;
    expect(s.commands).toBe(3);
    expect(s.steps).toBe(3);
    expect(s.dots).toBe(3);
  });

  it('caps the step dots', () => {
    const blocks = Array.from({ length: 30 }, (_, i) => tool(`r${i}`, 'Read', `f${i}`, '1 lines'));
    expect(foldTurn(blocks, opts()).summary!.dots).toBe(MAX_WORK_DOTS);
  });

  it('times thinking from the stamps when it can, and says so when it cannot', () => {
    const stamped = foldTurn([thought('th', 1000), tool('r', 'Read', 'a.ts', '1 lines', { at: 7000 })], opts()).summary!;
    expect(stamped.thoughts).toBe(1);
    expect(stamped.thoughtMs).toBe(6000);
    const unstamped = foldTurn([thought('th'), tool('r', 'Read', 'a.ts', '1 lines')], opts()).summary!;
    expect(unstamped.thoughtMs).toBeNull();
  });

  it('worked: first stamp → last stamp when settled; → now while live', () => {
    const blocks: TurnBlock[] = [tool('r', 'Read', 'a.ts', '1 lines', { at: 1000 }), prose('p', 'x', 73000)];
    expect(foldTurn(blocks, opts()).summary!.durationMs).toBe(72000);
    expect(foldTurn([...blocks, live('n', 'Bash', 'x')], opts({ live: true, now: 80000 })).summary!.durationMs).toBe(79000);
  });

  it('worked: falls back to the watched span, and to null when nothing can be claimed', () => {
    const blocks: TurnBlock[] = [tool('r', 'Read', 'a.ts', '1 lines')];
    expect(foldTurn(blocks, opts()).summary!.durationMs).toBeNull();
    expect(foldTurn(blocks, opts({ startedAt: 1000, endedAt: 4000 })).summary!.durationMs).toBe(3000);
    expect(foldTurn(blocks, opts({ live: true, now: 9000, startedAt: 1000 })).summary!.durationMs).toBe(8000);
  });
});

describe('workSummaryParts', () => {
  const base = { steps: 0, dots: 0, durationMs: null, thoughts: 0, thoughtMs: null, reads: 0, edits: 0, commands: 0, searches: 0, others: 0, added: 0, removed: 0 };

  it('reads like the mock: thought 6s · read 1 file · edited 2 files · ran 3 commands', () => {
    expect(workSummaryParts({ ...base, thoughts: 1, thoughtMs: 6000, reads: 1, edits: 2, commands: 3 })).toEqual([
      'thought 6s',
      'read 1 file',
      'edited 2 files',
      'ran 3 commands',
    ]);
  });

  it('singular/plural and the quieter kinds', () => {
    expect(workSummaryParts({ ...base, thoughts: 2, edits: 1, commands: 1, searches: 2, others: 1 })).toEqual([
      'thought',
      'edited 1 file',
      'ran 1 command',
      '2 searches',
      '1 other step',
    ]);
  });

  it('says nothing about a kind that did not happen', () => {
    expect(workSummaryParts(base)).toEqual([]);
  });
});

describe('firstErrorLine', () => {
  it('returns the first non-blank line, trimmed', () => {
    expect(firstErrorLine('\n  \n  Error: boom  \nstack')).toBe('Error: boom');
  });
  it('caps a long line with an ellipsis', () => {
    const line = firstErrorLine('x'.repeat(500));
    expect(line).toHaveLength(160);
    expect(line?.endsWith('…')).toBe(true);
  });
  it('is null for silence', () => {
    expect(firstErrorLine('')).toBeNull();
    expect(firstErrorLine(undefined)).toBeNull();
  });
});
