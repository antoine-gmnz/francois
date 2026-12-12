// Sidebar pane [1]'s SessionEvent router (fleet-board FR-2..7, overview feed).
// A plain `switch` over the SessionEvent tagged union so the compiler enforces
// exhaustiveness: every member of the union must appear in a `case` (handled
// or explicitly ignored) or the `default` branch's `never` narrowing fails to
// compile — adding a new SessionEvent variant without updating this switch is
// a build error, not a silently-dropped branch.
//
// Side effects are fully delegated to `ctx` so this stays pure/testable: the
// switch only decides WHICH callback fires for which event, never how the
// store is touched.

import type { AgentInfo, BlockId, PermissionAsk, RuntimeEventEnvelope, SessionEvent, SessionId, SessionQuestion, SessionStatus, ToolResultTone } from '../../../contract/common';

export interface SessionEventContext {
  onMeta: (meta: Extract<SessionEvent, { type: 'session.meta' }>['meta']) => void;
  onStatus: (sessionId: SessionId, status: SessionStatus) => void;
  onError: (sessionId: SessionId, message: string) => void;
  onUsage: (sessionId: SessionId, usedTokens: number, limitTokens: number) => void;
  onAgentUpdate: (agent: AgentInfo) => void;
  onRemoved: (sessionId: SessionId) => void;
  onRuntimeEvent: (event: RuntimeEventEnvelope) => void;
  // ── design 12b: the roster's live per-row signals ────────────────────────
  /** A turn began — the row's elapsed restarts and its activity line is stale. */
  onTurnStart: (sessionId: SessionId) => void;
  /**
   * transcript-perf FR-12: the SINGLE point a queued prompt enters the
   * transcript, whether or not this session's own SESSION tab is mounted to
   * see it — resolves (drains) that blockId out of the pending-queue strip.
   */
  onMessageUser: (sessionId: SessionId, blockId: BlockId) => void;
  /** The tool a RUNNING row names ('editing UsageBar.tsx'). */
  onToolStart: (sessionId: SessionId, blockId: BlockId, tool: string, summary: string) => void;
  /** FRAN-87: …and how it ended. */
  onToolDone: (sessionId: SessionId, blockId: BlockId, meta: string, tone?: ToolResultTone) => void;
  /** A gated call parked the turn — the roster answers it inline (Allow/Deny). */
  onPermissionAsked: (sessionId: SessionId, blockId: BlockId, ask: PermissionAsk) => void;
  /** …and its single resolution, whoever made it (the roster or the transcript). */
  onPermissionResolved: (sessionId: SessionId, blockId: BlockId) => void;
  /** FRAN-73: AskUserQuestion — the roster shows the question itself. */
  onQuestionAsked: (sessionId: SessionId, blockId: BlockId, questions: SessionQuestion[]) => void;
  onQuestionResolved: (sessionId: SessionId, blockId: BlockId) => void;
  /** /clear wiped the transcript: every signal above refers to a turn that is gone. */
  onCleared: (sessionId: SessionId) => void;
}

/** Routes one SessionEvent to its `ctx` callback. Unhandled types are a documented no-op. */
export function handleSessionEvent(e: SessionEvent, ctx: SessionEventContext): void {
  switch (e.type) {
    case 'session.meta':
      ctx.onMeta(e.meta);
      break;
    case 'session.status':
      ctx.onStatus(e.sessionId, e.status);
      break;
    case 'session.error':
      ctx.onError(e.sessionId, e.error.message);
      break;
    case 'context.usage':
      ctx.onUsage(e.sessionId, e.usedTokens, e.limitTokens);
      break;
    case 'agent.update':
      ctx.onAgentUpdate(e.agent);
      break;
    case 'session.removed':
      ctx.onRemoved(e.sessionId);
      break;
    case 'runtime.event':
      ctx.onRuntimeEvent(e);
      break;
    case 'message.user':
      ctx.onTurnStart(e.sessionId);
      ctx.onMessageUser(e.sessionId, e.blockId);
      break;
    case 'tool.start':
      ctx.onToolStart(e.sessionId, e.blockId, e.tool, e.summary);
      break;
    case 'tool.done':
      ctx.onToolDone(e.sessionId, e.blockId, e.meta, e.tone);
      break;
    case 'permission.asked':
      ctx.onPermissionAsked(e.sessionId, e.blockId, e.ask);
      break;
    case 'permission.resolved':
      ctx.onPermissionResolved(e.sessionId, e.blockId);
      break;
    case 'question.asked':
      ctx.onQuestionAsked(e.sessionId, e.blockId, e.questions);
      break;
    case 'question.resolved':
      ctx.onQuestionResolved(e.sessionId, e.blockId);
      break;
    case 'session.cleared':
      ctx.onCleared(e.sessionId);
      break;
    // Not sidebar-relevant — listed explicitly (rather than a catch-all) so a
    // new SessionEvent member fails the `default` exhaustiveness check below
    // instead of silently landing here.
    case 'assistant.delta':
    case 'assistant.done':
    case 'thinking.start':
    case 'thinking.done':
    case 'tool.update':
    case 'command.started':
    case 'command.output':
    case 'session.commands':
    case 'agent.step':
    case 'mcp.update':
    case 'workflow.update':
    case 'session.resumeFailed':
    case 'file.touched': // code-editor-agents: the Code tab's agent-touch record owns it
      break;
    default: {
      const exhaustive: never = e;
      return exhaustive;
    }
  }
}
