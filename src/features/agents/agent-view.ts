// Pure helpers for the subagent drill-in (AgentView.tsx) — Figma "Graphite &
// Signal" 17 · Subagent drill-in (138:6593, light 142:14663).

import type { AgentStatus } from '../../../contract/common';
import type { AgentBlock } from '../../../contract/agent-tab';
import { formatElapsed, type ConversationBlock, type UserConversationBlock } from '../../../contract/conversation-view';
import type { StateKind } from '../../ui/state-kind';
import { groupTurns, type TranscriptItem, type TranscriptTurn } from '../conversation/transcript-turns';

/** The header's state chip: glyph kind, tone modifier and its words. */
export interface AgentStateChip {
  kind: StateKind;
  label: string;
}

const CHIP: Record<AgentStatus, { kind: StateKind; word: string }> = {
  running: { kind: 'running', word: 'Running' },
  idle: { kind: 'idle', word: 'Idle' },
  done: { kind: 'done', word: 'Done' },
  error: { kind: 'failed', word: 'Failed' },
};

/** "Running · 02:32" — the state word and the agent's own elapsed time. */
export function agentStateChip(status: AgentStatus, elapsedMs: number): AgentStateChip {
  const { kind, word } = CHIP[status] ?? CHIP.idle;
  return { kind, label: `${word} · ${formatElapsed(elapsedMs)}` };
}

// FRAN-55 (UN-3): the drill-in reads as the session transcript does — the
// task the parent dispatched is a user turn, the subagent's work the turns that
// answer it — so both views go through the same Turn component.

/** The task turn's label, in place of the main transcript's `You`. */
export function taskTurnLabel(sessionName: string | null): string {
  return sessionName ? `Task from ${sessionName}` : 'Task';
}

/** The parent's task as the user block that opens the drill-in, stamped at the dispatch. */
export function taskBlock(agentId: string, task: string, startedAt: number): UserConversationBlock {
  return { kind: 'user', blockId: `task:${agentId}`, isStreaming: false, at: startedAt, text: task };
}

/** A drill-in row: a turn, or an engine notice standing alone between turns. */
export type DrillInItem = TranscriptTurn | { kind: 'card'; block: AgentBlock };

/**
 * The drill-in's rows: the task turn (when the agent carries one), then the
 * agent's blocks folded into turns exactly as the session transcript folds its
 * own (`groupTurns`). An engine notice is not a turn block, so it closes the
 * reply around it and stands as a card — the same place an approval card takes
 * in the session transcript. `previous` keeps unchanged turns' identity, so
 * Turn's memo bails on every settled turn.
 */
export function drillInItems(
  task: UserConversationBlock | null,
  blocks: readonly AgentBlock[],
  previous?: readonly DrillInItem[],
): DrillInItem[] {
  // A notice is outside ConversationBlock, but groupTurns only asks whether a
  // block is a turn block — anything else passes through untouched as a card.
  const all = (task ? [task, ...blocks] : [...blocks]) as ConversationBlock[];
  return groupTurns(all, previous as TranscriptItem[] | undefined) as DrillInItem[];
}

/** The no-input line where a composer would be. */
export function noInputLine(agentName: string, sessionName: string | null): string {
  return sessionName
    ? `Subagents take no input — ${agentName} reports back to ${sessionName} when done.`
    : `Subagents take no input — ${agentName} reports back to its session when done.`;
}

/** What a keydown needs to say for `Esc` to leave the drill-in. */
export interface BackEscapeInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  /** The focus is in a text field, a terminal or an open dialog — Esc is theirs. */
  focusOwnsEscape: boolean;
}

/**
 * `Esc to go back`: a bare Escape nobody else has claimed. A modal, the
 * palette, a popover or a text field consumes its own Escape first (they call
 * preventDefault, or own the focus), so leaving the drill-in is only ever the
 * fallback meaning of the key.
 */
export function isBackEscape(e: BackEscapeInput): boolean {
  if (e.key !== 'Escape') return false;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  return !e.defaultPrevented && !e.focusOwnsEscape;
}
