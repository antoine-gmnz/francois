import { describe, expect, it, vi } from 'vitest';
import type { AgentInfo, SessionEvent, SessionMeta } from '../../../contract/common';
import { handleSessionEvent, type SessionEventContext } from './sessionEventHandler';

type MockContext = { [K in keyof SessionEventContext]: ReturnType<typeof vi.fn> };

function makeCtx(): MockContext {
  return {
    onMeta: vi.fn(),
    onStatus: vi.fn(),
    onError: vi.fn(),
    onUsage: vi.fn(),
    onAgentUpdate: vi.fn(),
    onRemoved: vi.fn(),
    onRuntimeEvent: vi.fn(),
    onTurnStart: vi.fn(),
    onMessageUser: vi.fn(),
    onToolStart: vi.fn(),
    onToolDone: vi.fn(),
    onPermissionAsked: vi.fn(),
    onPermissionResolved: vi.fn(),
    onQuestionAsked: vi.fn(),
    onQuestionResolved: vi.fn(),
    onCleared: vi.fn(),
  };
}

function calledCount(ctx: MockContext): number {
  return Object.values(ctx).reduce((n, fn) => n + fn.mock.calls.length, 0);
}

const meta: SessionMeta = {
  id: 's1',
  name: 'session one',
  cwd: '/home/u/project',
  model: { id: 'm', label: 'Model' },
  status: 'running',
  contextUsedTokens: 0,
  contextLimitTokens: 100,
  startedAt: 0,
  lastActivityAt: 0,
  permissionMode: 'default',
  permissionModeSince: 0,
  runtime: 'native',
  accountId: 'default',
  agentRuntime: 'claude-code',
  protocol: 'anthropic',
  responseMode: 'default',
  allowGit: false,
};

const agent: AgentInfo = {
  id: 'a1',
  sessionId: 's1',
  name: 'test-writer',
  task: 'write tests',
  status: 'running',
  startedAt: 0,
  background: false,
  stepCount: 0,
};

describe('handleSessionEvent', () => {
  it('routes session.meta to onMeta with the meta', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'session.meta', meta }, ctx);
    expect(ctx.onMeta).toHaveBeenCalledWith(meta);
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes session.status to onStatus', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'session.status', sessionId: 's1', status: 'idle' }, ctx);
    expect(ctx.onStatus).toHaveBeenCalledWith('s1', 'idle');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes session.error to onError with the message', () => {
    const ctx = makeCtx();
    handleSessionEvent(
      { type: 'session.error', sessionId: 's1', error: { code: 'INTERNAL', message: 'boom' } },
      ctx,
    );
    expect(ctx.onError).toHaveBeenCalledWith('s1', 'boom');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes context.usage to onUsage', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'context.usage', sessionId: 's1', usedTokens: 10, limitTokens: 200 }, ctx);
    expect(ctx.onUsage).toHaveBeenCalledWith('s1', 10, 200);
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes agent.update to onAgentUpdate', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'agent.update', agent }, ctx);
    expect(ctx.onAgentUpdate).toHaveBeenCalledWith(agent);
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes session.removed to onRemoved', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'session.removed', sessionId: 's1' }, ctx);
    expect(ctx.onRemoved).toHaveBeenCalledWith('s1');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes runtime.event to onRuntimeEvent with the complete envelope', () => {
    const ctx = makeCtx();
    const event: Extract<SessionEvent, { type: 'runtime.event' }> = {
      type: 'runtime.event',
      sessionId: 's1',
      generation: 'g1',
      sequence: 1,
      at: 0,
      event: { kind: 'run.state', state: 'running' },
    };
    handleSessionEvent(event, ctx);
    expect(ctx.onRuntimeEvent).toHaveBeenCalledWith(event);
    expect(calledCount(ctx)).toBe(1);
  });

  // ── design 12b: the roster's own live signals ─────────────────────────────
  it('routes message.user to onTurnStart AND onMessageUser (transcript-perf FR-12)', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'message.user', sessionId: 's1', blockId: 'b1', text: 'hi' }, ctx);
    expect(ctx.onTurnStart).toHaveBeenCalledWith('s1');
    expect(ctx.onMessageUser).toHaveBeenCalledWith('s1', 'b1');
    expect(calledCount(ctx)).toBe(2);
  });

  it('routes tool.start to onToolStart with its block, the tool and its summary', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'tool.start', sessionId: 's1', blockId: 'b1', tool: 'Edit', summary: 'a/b.ts' }, ctx);
    expect(ctx.onToolStart).toHaveBeenCalledWith('s1', 'b1', 'Edit', 'a/b.ts');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes tool.done to onToolDone with its meta and tone (FRAN-87)', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'tool.done', sessionId: 's1', blockId: 'b1', meta: 'error', tone: 'error' }, ctx);
    expect(ctx.onToolDone).toHaveBeenCalledWith('s1', 'b1', 'error', 'error');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes permission.asked to onPermissionAsked with the block AND the ask', () => {
    const ctx = makeCtx();
    const ask = { toolName: 'Bash', summary: 'x', inputJson: '{}', cwd: '/', pattern: 'Bash(*)', patternLabel: 'any bash' };
    handleSessionEvent({ type: 'permission.asked', sessionId: 's1', blockId: 'b1', ask }, ctx);
    expect(ctx.onPermissionAsked).toHaveBeenCalledWith('s1', 'b1', ask);
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes permission.resolved to onPermissionResolved, whatever the outcome', () => {
    for (const state of ['allowed', 'denied', 'cancelled'] as const) {
      const ctx = makeCtx();
      handleSessionEvent({ type: 'permission.resolved', sessionId: 's1', blockId: 'b1', state }, ctx);
      expect(ctx.onPermissionResolved).toHaveBeenCalledWith('s1', 'b1');
      expect(calledCount(ctx)).toBe(1);
    }
  });

  it('routes session.cleared to onCleared', () => {
    const ctx = makeCtx();
    handleSessionEvent({ type: 'session.cleared', sessionId: 's1' }, ctx);
    expect(ctx.onCleared).toHaveBeenCalledWith('s1');
    expect(calledCount(ctx)).toBe(1);
  });

  it('routes a question and its resolution (FRAN-73)', () => {
    const ctx = makeCtx();
    const questions = [{ question: 'Which branch?', header: 'Base', options: [], multiSelect: false }];
    handleSessionEvent({ type: 'question.asked', sessionId: 's1', blockId: 'b1', questions }, ctx);
    handleSessionEvent({ type: 'question.resolved', sessionId: 's1', blockId: 'b1', state: 'answered' }, ctx);
    expect(ctx.onQuestionAsked).toHaveBeenCalledWith('s1', 'b1', questions);
    expect(ctx.onQuestionResolved).toHaveBeenCalledWith('s1', 'b1');
    expect(calledCount(ctx)).toBe(2);
  });

  // Every event type the sidebar does not act on: no ctx callback fires.
  const ignored: SessionEvent[] = [
    { type: 'assistant.delta', sessionId: 's1', blockId: 'b1', text: 'hi', offset: 0 },
    { type: 'assistant.done', sessionId: 's1', blockId: 'b1', text: 'hi' },
    { type: 'command.started', sessionId: 's1', blockId: 'b1', command: '/x' },
    { type: 'command.output', sessionId: 's1', blockId: 'b1', card: { kind: 'notice', text: 'x' } },
    { type: 'session.commands', sessionId: 's1', commands: [] },
    // FRAN-87: a subagent's tools come this way, so none reaches its parent's steps.
    { type: 'agent.step', sessionId: 's1', agentId: 'a1', step: { seq: 1, kind: 'tool', at: 0, label: 'x' } },
    { type: 'mcp.update', sessionId: 's1', server: { name: 'srv', scope: 'project', status: 'connected' } },
    { type: 'session.resumeFailed', sessionId: 's1' },
  ];

  it.each(ignored)('does not call any ctx callback for $type', (e) => {
    const ctx = makeCtx();
    handleSessionEvent(e, ctx);
    expect(calledCount(ctx)).toBe(0);
  });
});
