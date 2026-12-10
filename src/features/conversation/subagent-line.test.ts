import { describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../../contract/common';
import type { ConversationBlock, SubagentConversationBlock } from '../../../contract/conversation-view';
import { resolveSubagentRefs, subagentLineText, subagentRuns } from './subagent-line';
import type { TranscriptItem } from './transcript-turns';

function sub(id: string, agentName: string): SubagentConversationBlock {
  return {
    kind: 'subagent',
    blockId: id,
    isStreaming: false,
    glyph: '⇉',
    glyphColor: '#b39ede',
    bodyColor: '#c3c9d4',
    agentName,
  };
}

function tool(id: string): ConversationBlock {
  return {
    kind: 'tool',
    blockId: id,
    isStreaming: false,
    glyph: '⏺',
    glyphColor: '#c3c9d4',
    bodyColor: '#c3c9d4',
    tool: 'Read',
    target: 'a.ts',
  } as unknown as ConversationBlock;
}

function turn(id: string, blocks: ConversationBlock[]): TranscriptItem {
  return { kind: 'turn', turnId: id, role: 'assistant', blocks } as unknown as TranscriptItem;
}

function agent(id: string, name: string, startedAt: number): AgentInfo {
  return { id, sessionId: 's', name, task: '', status: 'running', startedAt, background: false, stepCount: 0 };
}

describe('subagentRuns', () => {
  it('folds consecutive dispatches into one line led by the first', () => {
    const runs = subagentRuns([turn('t', [sub('a', 'test-writer'), sub('b', 'reviewer')])]);
    const lead = runs.get('a');
    expect(lead?.lead).toBe(true);
    expect(lead?.lead && lead.members.map((m) => m.agentName)).toEqual(['test-writer', 'reviewer']);
    expect(runs.get('b')).toEqual({ lead: false });
  });

  it('a tool call between two dispatches starts a new line', () => {
    const runs = subagentRuns([turn('t', [sub('a', 'x'), tool('r'), sub('b', 'y')])]);
    expect(runs.get('a')?.lead).toBe(true);
    expect(runs.get('b')?.lead).toBe(true);
    expect(runs.has('r')).toBe(false);
  });

  it('never joins dispatches across turns, and ignores cards', () => {
    const card = { kind: 'card', block: { kind: 'permission', blockId: 'p' } } as unknown as TranscriptItem;
    const runs = subagentRuns([turn('t1', [sub('a', 'x')]), card, turn('t2', [sub('b', 'y')])]);
    expect(runs.get('a')?.lead).toBe(true);
    expect(runs.get('b')?.lead).toBe(true);
  });
});

describe('subagentLineText', () => {
  it('counts and names each subagent with its provider', () => {
    expect(subagentLineText(['test-writer', 'reviewer'], 'Claude')).toEqual({
      count: '2 subagents',
      list: 'test-writer on Claude · reviewer on Claude',
    });
  });

  it('is singular for one', () => {
    expect(subagentLineText(['reviewer'], 'Codex').count).toBe('1 subagent');
  });
});

describe('resolveSubagentRefs', () => {
  it('matches by name in dispatch order, the k-th same name to the k-th agent', () => {
    const agents = [agent('u2', 'reviewer', 20), agent('u1', 'reviewer', 10), agent('u3', 'writer', 15)];
    const refs = resolveSubagentRefs(['reviewer', 'writer', 'reviewer'], agents);
    expect(refs.map((r) => r?.id)).toEqual(['u1', 'u3', 'u2']);
  });

  it('leaves an unmatched name null rather than guessing', () => {
    expect(resolveSubagentRefs(['ghost'], [agent('u1', 'reviewer', 1)])).toEqual([null]);
  });
});
