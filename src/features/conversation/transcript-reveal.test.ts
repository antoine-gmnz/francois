// FRAN-62 (TC-14): nothing Focus folds is out of reach — search, reveal, and the foot line.
import { describe, expect, it } from 'vitest';
import {
  classifyToolStart,
  type AssistantConversationBlock,
  type ConversationBlock,
  type SubagentConversationBlock,
  type ThinkingConversationBlock,
  type ToolConversationBlock,
  type UserConversationBlock,
} from '../../../contract/conversation-view';
import { foldTranscript } from './transcript-fold';
import { blockSearchText, densityHint, densityHintParts, findMatches, foldTally, resolveRevealTarget, revealPlan } from './transcript-reveal';
import { groupTurns, type TranscriptItem } from './transcript-turns';

// ---------- fixtures ----------

function tool(blockId: string, name: string, summary: string, meta = 'ok', extra: Partial<ToolConversationBlock> = {}): ToolConversationBlock {
  const started = classifyToolStart(name, summary, blockId);
  if (started.kind !== 'tool') throw new Error('expected a tool block');
  return { ...started, isStreaming: false, meta, ...extra };
}
const ask = (blockId: string, text: string): UserConversationBlock => ({ kind: 'user', blockId, isStreaming: false, text }) as UserConversationBlock;
const prose = (blockId: string, text: string): AssistantConversationBlock =>
  ({ kind: 'assistant', blockId, isStreaming: false, glyph: '●', glyphColor: '#c3f53f', bodyColor: '#c3c9d4', text }) as AssistantConversationBlock;
const thought = (blockId: string, text: string): ThinkingConversationBlock => ({ kind: 'thinking', blockId, isStreaming: false, text });
const dispatch = (blockId: string, agentName: string, at?: number): SubagentConversationBlock => ({
  kind: 'subagent',
  blockId,
  isStreaming: false,
  glyph: '⇉',
  glyphColor: '#b39ede',
  bodyColor: '#c3c9d4',
  agentName,
  ...(at !== undefined ? { at } : {}),
});

function transcript(...exchanges: ConversationBlock[][]): TranscriptItem[] {
  return groupTurns(exchanges.flat());
}

/** Exchange 1 (folds once exchange 2 exists): a read, an edit, a thought, an answer. */
const items = transcript(
  [ask('u1', 'fix the parser'), thought('t1', 'the tokenizer drops quotes'), tool('r1', 'Read', 'src/parser.ts'), tool('e1', 'Edit', 'src/parser.ts', '+4 −1'), prose('a1', 'Fixed it.')],
  [ask('u2', 'now the docs'), tool('r2', 'Read', 'README.md'), tool('b2', 'Bash', 'npm test'), prose('a2', 'Docs updated.')],
);
const focusEntries = foldTranscript(items, { opened: new Set() });

// ---------- search ----------

describe('findMatches', () => {
  it('finds prose, thoughts and steps — folded ones included — in transcript order, ignoring case', () => {
    expect(findMatches(items, 'PARSER')).toEqual(['u1', 'r1', 'e1']);
    expect(findMatches(items, 'tokenizer')).toEqual(['t1']);
    expect(findMatches(items, 'npm test')).toEqual(['b2']);
  });

  it('finds nothing for a blank query', () => {
    expect(findMatches(items, '   ')).toEqual([]);
  });

  it("reads a step's output and a card's own words", () => {
    const withOutput = tool('x', 'Bash', 'ls', 'ok', {
      execution: { id: 'c', name: 'Bash', status: 'succeeded', inputText: '', outputText: 'needle.txt', inputTruncated: false, outputTruncated: false },
    });
    expect(blockSearchText(withOutput)).toContain('needle.txt');
    const question = { kind: 'question', blockId: 'q', isStreaming: false, state: 'answered', questions: [{ question: 'Which branch?' }] } as unknown as ConversationBlock;
    expect(blockSearchText(question)).toContain('Which branch?');
    expect(blockSearchText(question)).not.toContain('answered');
  });
});

// ---------- reveal ----------

describe('resolveRevealTarget', () => {
  it('lands on a rendered block, and on nothing for one paged out', () => {
    expect(resolveRevealTarget(items, { kind: 'block', blockId: 'e1' })).toBe('e1');
    expect(resolveRevealTarget(items, { kind: 'block', blockId: 'gone' })).toBeNull();
  });

  it("lands a path on the latest step that edited it, else the latest that touched it", () => {
    expect(resolveRevealTarget(items, { kind: 'path', path: 'src/parser.ts' })).toBe('e1');
    expect(resolveRevealTarget(items, { kind: 'path', path: 'README.md' })).toBe('r2');
    // A tree path and an absolute summary still name the same file.
    const abs = transcript([ask('u', 'x'), tool('w', 'Write', 'C:\\repo\\src\\new.ts')]);
    expect(resolveRevealTarget(abs, { kind: 'path', path: 'src/new.ts' })).toBe('w');
    expect(resolveRevealTarget(items, { kind: 'path', path: 'parser.ts.bak' })).toBeNull();
  });

  it('lands a subagent on its dispatch (by type), nearest in time when the type repeats', () => {
    const runs = transcript([ask('u', 'go'), dispatch('d1', 'reviewer', 1_000), prose('p', 'then'), dispatch('d2', 'reviewer', 9_000), dispatch('d3', 'test-writer', 9_100)]);
    expect(resolveRevealTarget(runs, { kind: 'dispatch', workflow: false, match: 'reviewer', at: 8_000 })).toBe('d2');
    expect(resolveRevealTarget(runs, { kind: 'dispatch', workflow: false, match: 'reviewer', at: 1_200 })).toBe('d1');
    expect(resolveRevealTarget(runs, { kind: 'dispatch', workflow: false, match: 'explorer', at: 1_000 })).toBeNull();
  });

  it('lands a workflow run on its Workflow call, by name when it can', () => {
    const flows = transcript([ask('u', 'go'), tool('w1', 'Workflow', 'review-changes', 'ok', { at: 100 }), tool('w2', 'Workflow', 'ship', 'ok', { at: 200 })]);
    expect(resolveRevealTarget(flows, { kind: 'dispatch', workflow: true, match: 'ship', at: 0 })).toBe('w2');
    expect(resolveRevealTarget(flows, { kind: 'dispatch', workflow: true, match: 'nameless', at: 110 })).toBe('w1');
  });
});

describe('revealPlan', () => {
  it('reopens the digest holding a block of a folded exchange, and names the turn whose work line holds it', () => {
    const turnId = items.find((it) => it.kind === 'turn' && it.role === 'assistant' && it.blocks.some((b) => b.blockId === 'e1'));
    expect(revealPlan(items, focusEntries, 'e1')).toEqual({ blockId: 'e1', promptId: 'u1', turnId: turnId?.kind === 'turn' ? turnId.turnId : null });
  });

  it('opens no digest for the exchange still drawn, or one the reader already reopened', () => {
    expect(revealPlan(items, focusEntries, 'b2')?.promptId).toBeNull();
    const reopened = foldTranscript(items, { opened: new Set(['u1']) });
    expect(revealPlan(items, reopened, 'e1')?.promptId).toBeNull();
    const detailed = foldTranscript(items, { opened: new Set(), density: 'detailed' });
    expect(revealPlan(items, detailed, 'e1')?.promptId).toBeNull();
  });

  it('names no turn for a prompt, and returns null for a block not rendered', () => {
    expect(revealPlan(items, focusEntries, 'u2')).toEqual({ blockId: 'u2', promptId: null, turnId: null });
    expect(revealPlan(items, focusEntries, 'gone')).toBeNull();
  });
});

// ---------- the foot line ----------

describe('foldTally + densityHint', () => {
  it('counts the closed digests and the steps folded in the replies still drawn', () => {
    // Exchange 1 is a digest (1 turn); exchange 2's reply folds its read + test run (2 steps).
    expect(foldTally(focusEntries)).toEqual({ steps: 2, turns: 1 });
    expect(densityHint('focus', { steps: 2, turns: 1 })).toBe('Focus · 2 steps and 1 turn folded · v for Detailed');
  });

  it("counts a reopened exchange's steps instead of its digest", () => {
    const reopened = foldTranscript(items, { opened: new Set(['u1']) });
    expect(foldTally(reopened)).toEqual({ steps: 2 + 3, turns: 0 });
  });

  it('leaves out what the renderer keeps (the plan card)', () => {
    expect(foldTally(focusEntries, new Set(['b2']))).toEqual({ steps: 1, turns: 1 });
  });

  it('reads singulars, drops an empty half, and says nothing when nothing folded', () => {
    expect(densityHint('focus', { steps: 1, turns: 0 })).toBe('Focus · 1 step folded · v for Detailed');
    expect(densityHint('focus', { steps: 0, turns: 9 })).toBe('Focus · 9 turns folded · v for Detailed');
    expect(densityHint('focus', { steps: 0, turns: 0 })).toBeNull();
  });

  it('splits into the parts the foot line draws (mode, what folded, the other density)', () => {
    expect(densityHintParts('focus', { steps: 9, turns: 2 })).toEqual({ mode: 'Focus', folded: '9 steps and 2 turns folded', other: 'Detailed' });
    expect(densityHintParts('detailed', { steps: 9, turns: 2 })).toEqual({ mode: 'Detailed', folded: null, other: 'Focus' });
    expect(densityHintParts('focus', { steps: 0, turns: 0 })).toBeNull();
  });

  it('in Detailed, names the way back', () => {
    const detailed = foldTranscript(items, { opened: new Set(), density: 'detailed' });
    expect(foldTally(detailed).turns).toBe(0);
    expect(densityHint('detailed', { steps: 0, turns: 0 })).toBe('Detailed · v for Focus');
  });
});
