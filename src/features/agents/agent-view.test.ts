import { describe, expect, it } from 'vitest';
import type { AgentBlock } from '../../../contract/agent-tab';
import { agentStateChip, drillInItems, isBackEscape, noInputLine, taskBlock, taskTurnLabel } from './agent-view';

describe('agentStateChip', () => {
  it('reads the state word and the elapsed clock', () => {
    expect(agentStateChip('running', 152_000)).toEqual({ kind: 'running', label: 'Running · 02:32' });
  });

  it('maps every settled status onto its glyph', () => {
    expect(agentStateChip('done', 48_000)).toEqual({ kind: 'done', label: 'Done · 00:48' });
    expect(agentStateChip('error', 72_000)).toEqual({ kind: 'failed', label: 'Failed · 01:12' });
    expect(agentStateChip('idle', 0)).toEqual({ kind: 'idle', label: 'Idle · 00:00' });
  });
});

describe('taskTurnLabel', () => {
  it('names the parent the task came from', () => {
    expect(taskTurnLabel('orbit-api')).toBe('Task from orbit-api');
  });

  it('never invents a parent it does not have', () => {
    expect(taskTurnLabel(null)).toBe('Task');
  });
});

describe('taskBlock', () => {
  it('is a settled user block stamped at the dispatch', () => {
    expect(taskBlock('a1', 'Write a test', 1_000)).toEqual({
      kind: 'user',
      blockId: 'task:a1',
      isStreaming: false,
      at: 1_000,
      text: 'Write a test',
    });
  });
});

describe('drillInItems', () => {
  const said = (id: string): AgentBlock =>
    ({ kind: 'assistant', blockId: id, isStreaming: false, text: 'hi' }) as unknown as AgentBlock;
  const ran = (id: string): AgentBlock =>
    ({ kind: 'tool', blockId: id, isStreaming: false, toolName: 'Read' }) as unknown as AgentBlock;
  const notice = (id: string): AgentBlock => ({ kind: 'notice', blockId: id, isStreaming: false, text: 'done' });
  const task = taskBlock('a1', 'Write a test', 1_000);

  it('opens on the task as a user turn, then the agent reply as one turn', () => {
    const items = drillInItems(task, [said('b1'), ran('b2'), ran('b3')]);
    expect(items.map((i) => (i.kind === 'turn' ? `${i.role}:${i.blocks.length}` : `card:${i.block.kind}`))).toEqual([
      'user:1',
      'assistant:3',
    ]);
    expect(items[0]).toMatchObject({ kind: 'turn', turnId: 'task:a1' });
  });

  it('stands an engine notice alone, closing the reply around it', () => {
    const items = drillInItems(task, [said('b1'), notice('n1'), ran('b2')]);
    expect(items.map((i) => (i.kind === 'turn' ? `${i.role}:${i.turnId}` : `card:${i.block.blockId}`))).toEqual([
      'user:task:a1',
      'assistant:b1',
      'card:n1',
      'assistant:b2',
    ]);
  });

  it('has no task turn when the agent carries no task', () => {
    const items = drillInItems(null, [said('b1')]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'turn', role: 'assistant' });
  });

  it('reuses an unchanged turn from the previous render', () => {
    const blocks = [said('b1')];
    const first = drillInItems(task, blocks);
    const second = drillInItems(task, blocks, first);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });
});

describe('noInputLine', () => {
  it('names the parent session it reports back to', () => {
    expect(noInputLine('test-writer', 'orbit-api')).toBe(
      'Subagents take no input — test-writer reports back to orbit-api when done.',
    );
  });

  it('never invents a session name it does not have', () => {
    expect(noInputLine('test-writer', null)).toBe(
      'Subagents take no input — test-writer reports back to its session when done.',
    );
  });
});

describe('isBackEscape', () => {
  const base = {
    key: 'Escape',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    focusOwnsEscape: false,
  };

  it('goes back on a bare, unclaimed Escape', () => {
    expect(isBackEscape(base)).toBe(true);
  });

  it('ignores other keys and modified Escapes', () => {
    expect(isBackEscape({ ...base, key: 'Enter' })).toBe(false);
    expect(isBackEscape({ ...base, shiftKey: true })).toBe(false);
    expect(isBackEscape({ ...base, metaKey: true })).toBe(false);
  });

  it('leaves an Escape someone else claimed alone', () => {
    expect(isBackEscape({ ...base, defaultPrevented: true })).toBe(false);
    expect(isBackEscape({ ...base, focusOwnsEscape: true })).toBe(false);
  });
});
