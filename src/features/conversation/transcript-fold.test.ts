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

// ---------- FRAN-61 (TC-13): finished turns become one-line digests ----------

import type { ConversationBlock, NoticeConversationBlock, UserConversationBlock } from '../../../contract/conversation-view';
import { digestOutcome, foldTranscript, lastFigure, type TranscriptEntry } from './transcript-fold';
import { formatClock, groupTurns, type TranscriptItem } from './transcript-turns';

const ask = (blockId: string, text: string, at?: number): UserConversationBlock => ({
  kind: 'user',
  blockId,
  isStreaming: false,
  text,
  ...(at !== undefined ? { at } : {}),
} as UserConversationBlock);
const card = (blockId: string, kind: 'permission' | 'question', state: string): ConversationBlock =>
  ({ kind, blockId, isStreaming: false, state } as unknown as ConversationBlock);
const notice = (blockId: string, tone: NoticeConversationBlock['tone']): NoticeConversationBlock => ({
  kind: 'notice',
  blockId,
  isStreaming: false,
  tone,
  text: 'boom',
});
const failedBash = (id: string, summary: string) => tool(id, 'Bash', summary, 'error', { tone: 'error' });

/** Two-plus exchanges: each `[prompt, ...reply]`. */
function transcript(...exchanges: ConversationBlock[][]): TranscriptItem[] {
  return groupTurns(exchanges.flat());
}
const kinds = (entries: TranscriptEntry[]) =>
  entries.map((e) => (e.kind === 'item' ? (e.item.kind === 'turn' ? `${e.item.role}:${e.item.turnId}` : `card:${e.item.block.blockId}`) : e.kind === 'digest' ? `digest:${e.digest.promptId}${e.open ? ':open' : ''}` : `earlier:${e.count}`));
const fold = (items: TranscriptItem[], opened: string[] = [], hold: string[] = []) =>
  foldTranscript(items, { opened: new Set(opened), hold: new Set(hold) });

describe('foldTranscript — which turns fold', () => {
  it('folds every exchange a later prompt follows, under one EARLIER label; the last stays open', () => {
    const items = transcript(
      [ask('u1', 'one', 1000), prose('a1', 'done')],
      [ask('u2', 'two', 2000), prose('a2', 'done')],
      [ask('u3', 'three', 3000), prose('a3', 'done')],
    );
    expect(kinds(fold(items))).toEqual(['earlier:2', 'digest:u1', 'digest:u2', 'user:u3', 'assistant:a1'.replace('a1', 'a3')]);
  });

  it('a lone exchange never folds — nothing came after it', () => {
    const items = transcript([ask('u1', 'one'), prose('a1')]);
    expect(kinds(fold(items))).toEqual(['user:u1', 'assistant:a1']);
  });

  it('Detailed leaves the transcript as it is', () => {
    const items = transcript([ask('u1', 'one'), prose('a1')], [ask('u2', 'two'), prose('a2')]);
    expect(kinds(foldTranscript(items, { density: 'detailed', opened: new Set() }))).toEqual(['user:u1', 'assistant:a1', 'user:u2', 'assistant:a2']);
  });

  it('never folds an exchange with an unanswered approval or question — and it splits the group', () => {
    const items = transcript(
      [ask('u1', 'one'), prose('a1')],
      [ask('u2', 'two'), prose('a2'), card('p2', 'permission', 'pending')],
      [ask('u3', 'three'), prose('a3'), card('q3', 'question', 'pending')],
      [ask('u4', 'four'), prose('a4'), card('p4', 'permission', 'allowed')],
      [ask('u5', 'five'), prose('a5')],
    );
    expect(kinds(fold(items))).toEqual([
      'earlier:1', 'digest:u1',
      'user:u2', 'assistant:a2', 'card:p2',
      'user:u3', 'assistant:a3', 'card:q3',
      'earlier:1', 'digest:u4',
      'user:u5', 'assistant:a5',
    ]);
  });

  it('never folds an exchange that ends on an unresolved error; a later successful step resolves it', () => {
    const items = transcript(
      [ask('u1', 'one'), failedBash('t1', 'npm test'), prose('a1', 'tests fail')],
      [ask('u2', 'two'), failedBash('t2', 'npm test'), tool('t2b', 'Bash', 'npm test', '12 lines'), prose('a2')],
      [ask('u3', 'three'), prose('a3'), notice('n3', 'error')],
      [ask('u4', 'four'), prose('a4')],
    );
    expect(kinds(fold(items))).toEqual([
      'user:u1', 'assistant:t1',
      'earlier:1', 'digest:u2',
      'user:u3', 'assistant:a3', 'card:n3',
      'user:u4', 'assistant:a4',
    ]);
  });

  it('never folds while anything in the exchange still streams', () => {
    const items = transcript([ask('u1', 'one'), live('t1', 'Bash', 'sleep 9')], [ask('u2', 'two')]);
    expect(kinds(fold(items))).toEqual(['user:u1', 'assistant:t1', 'user:u2']);
  });

  it('never folds an exchange holding a block the host draws as something else', () => {
    const items = transcript([ask('u1', 'one'), tool('t1', 'Bash', 'francois session spawn', '1 lines')], [ask('u2', 'two')]);
    expect(kinds(fold(items, [], ['t1']))).toEqual(['user:u1', 'assistant:t1', 'user:u2']);
  });

  it('a window that opens mid-exchange leaves the headless fragment as it is; paged-in history arrives folded', () => {
    const items = groupTurns([prose('a0'), ask('u1', 'one'), prose('a1'), ask('u2', 'two'), prose('a2')]);
    expect(kinds(fold(items))).toEqual(['assistant:a0', 'earlier:1', 'digest:u1', 'user:u2', 'assistant:a2']);
  });

  it('an opened turn reopens in place, inside its group, behind its own header', () => {
    const items = transcript(
      [ask('u1', 'one'), prose('a1')],
      [ask('u2', 'two'), prose('a2'), card('c2', 'permission', 'denied')],
      [ask('u3', 'three'), prose('a3')],
    );
    expect(kinds(fold(items, ['u1']))).toEqual(['earlier:2', 'digest:u1:open', 'user:u1', 'assistant:a1', 'digest:u2', 'user:u3', 'assistant:a3']);
  });

  it('the label spans the first to the last folded prompt', () => {
    const items = transcript([ask('u1', 'one', 1000), prose('a1')], [ask('u2', 'two', 9000), prose('a2')], [ask('u3', 'three')]);
    const label = fold(items)[0]!;
    expect(label).toMatchObject({ kind: 'earlier', count: 2, from: 1000, to: 9000 });
    expect(formatClock(1000)).toMatch(/^\d\d:\d\d$/);
  });

  it('twenty finished turns fold into twenty one-line digests under one label', () => {
    const exchanges = Array.from({ length: 21 }, (_, i) => [ask(`u${i}`, `ask ${i}`, i * 1000), tool(`t${i}`, 'Read', 'a.ts', '10 lines'), prose(`a${i}`)]);
    const entries = fold(transcript(...exchanges));
    expect(entries.filter((e) => e.kind === 'earlier')).toHaveLength(1);
    expect(entries.filter((e) => e.kind === 'digest')).toHaveLength(20);
  });
});

describe('foldTranscript — what a digest says', () => {
  const digestOf = (...reply: ConversationBlock[]) => {
    const entries = fold(transcript([ask('u1', '  Map every caller\nof withRetry  ', 5000), ...reply], [ask('u2', 'next')]));
    const d = entries.find((e) => e.kind === 'digest');
    if (d?.kind !== 'digest') throw new Error('expected a digest');
    return d.digest;
  };

  it('the ask is the prompt\'s first line; the time is the prompt\'s stamp', () => {
    const d = digestOf(prose('a1'));
    expect(d.ask).toBe('Map every caller');
    expect(d.at).toBe(5000);
  });

  it('the preview is the last thing the assistant said', () => {
    expect(digestOf(prose('a1', 'first'), tool('t1', 'Read', 'a.ts', '3 lines'), prose('a2', '  last answer  ')).preview).toBe('last answer');
    expect(digestOf(tool('t1', 'Read', 'a.ts', '3 lines')).preview).toBeNull();
  });
});

describe('digestOutcome — the last telling figure of the turn', () => {
  const blocks = (...b: ConversationBlock[]) => b;

  it('lines changed, then tests pass, in green', () => {
    expect(
      digestOutcome(blocks(tool('e1', 'Edit', 'a.ts', '+40 −0'), tool('e2', 'MultiEdit', 'b.ts', '+8 −0'), tool('w', 'Write', 'c.ts', '30 lines'), tool('b1', 'Bash', 'npm test -- auth', '12 lines'), prose('a', 'All good.'))),
    ).toEqual([
      { tone: 'add', text: '+48' },
      { tone: 'pass', text: 'tests pass' },
    ]);
  });

  it('removals ride beside the additions', () => {
    expect(digestOutcome(blocks(tool('e1', 'Edit', 'a.ts', '+5 −3')))).toEqual([
      { tone: 'add', text: '+5' },
      { tone: 'del', text: '−3' },
    ]);
  });

  it('a pull request opened is the outcome when it came last', () => {
    expect(digestOutcome(blocks(tool('b1', 'Bash', 'cargo test', '3 lines'), tool('b2', 'Bash', 'gh pr create --draft --title x', '1 lines')))).toEqual([
      { tone: 'pass', text: 'PR opened' },
    ]);
  });

  it('a failed test run is never "tests pass"', () => {
    expect(digestOutcome(blocks(failedBash('b1', 'npm test'), prose('a', 'Gave up.')))).toEqual([]);
  });

  it('with no change and no check, the last figure the answer stated', () => {
    expect(digestOutcome(blocks(tool('g', 'Grep', 'withRetry', '14 matches · 5 files'), prose('a', 'There are 14 call sites; see `v1.2` notes.')))).toEqual([
      { tone: 'plain', text: '14 call sites' },
    ]);
  });

  it.each([
    'cat vitest.config.ts',
    'npm i -D vitest',
    'grep jest package.json',
    'git commit -m "fix jest"',
    'npm test -- --reporter=dot 2>&1 | tail -5',
    'npm test; echo done',
    'npm test || true',
    'npx vitest run src/features/conversation/transcript-fold.test',
  ])('never claims "tests pass" off %s', (cmd) => {
    expect(digestOutcome(blocks(tool('b1', 'Bash', cmd, '5 lines'), prose('a', 'Done.')))).toEqual([]);
  });

  it.each(['npm test', 'cd src-tauri && cargo test --quiet', 'CI=1 npx vitest run', 'pytest -q'])('claims "tests pass" off a clean %s', (cmd) => {
    expect(digestOutcome(blocks(tool('b1', 'Bash', cmd, '5 lines')))).toEqual([{ tone: 'pass', text: 'tests pass' }]);
  });

  it('nothing to claim, nothing shown', () => {
    expect(digestOutcome(blocks(prose('a', 'Sure, done.')))).toEqual([]);
  });
});

describe('lastFigure', () => {
  it.each([
    ['Found 14 call sites across 5 files.', '5 files'],
    ['There are 14 call sites; that is all.', '14 call sites'],
    ['Updated 3 tests', '3 tests'],
    ['See line 42 of foo.ts', null],
    ['Took 10:31 and version 1.2.3', null],
    ['```\n99 bottles\n```\nNo numbers here', null],
    ['`7 items` inline code only', null],
    ['1,204 rows migrated', '1,204 rows migrated'],
  ])('%s → %s', (text, want) => {
    expect(lastFigure(text)).toBe(want);
  });
});
