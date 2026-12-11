// design 12b: the two strings a state-grouped roster row needs that are not
// already a formatted figure.
//
//  - `askLine`  (moved to src/lib/ask-line.ts — the roster, the Overview and
//               the orchestrator's Fleet cards all print the same ask).
//  - `rowTitle` everything 12b took OFF the row — path, branch, model, context —
//               folded into the hover title, so nothing is lost, only moved.
//
// Pure; the components below assemble DOM around them.

import type { PermissionAsk, SessionMeta } from '../../../contract/common';
import { formatContextTokens } from '../../../contract/conversation-view';
import type { SessionDerived } from '../../../contract/fleet-board';
import { displayWslCwd } from '../../../contract/wsl-filesystem';
import { askLine } from '../../lib/ask-line';
import { abbreviate } from '../../lib/path';
import { UNKNOWN_METRIC } from './runtime-metrics';
import { worktreeChipLabel } from './worktree';
import { sessionIsRetired } from '../../lib/runtimeCapability';

/**
 * The row's hover title. 12b drops the cwd line, the model chip and the context
 * figure from the quiet rows and the branch line from all of them — this is
 * where they go. Segments that say nothing (no worktree, no context limit) are
 * left out rather than rendered as a dash.
 */
export function rowTitle(session: SessionMeta, home: string): string {
  const parts: string[] = [session.name];
  const cwd = displayWslCwd(session.cwd) ?? abbreviate(session.cwd, home);
  if (cwd) parts.push(cwd);
  if (session.worktree) parts.push(worktreeChipLabel(session.worktree));
  if (session.model.label) parts.push(session.model.label);
  const context = rosterContextReadout(session);
  if (context) parts.push(`${context.usedLabel}/${context.windowLabel}`);
  return parts.join(' · ');
}

/** split-by-4 FR-22, FRAN-74: a paned row's badge — `P1`…`P4`, the number `⌘<n>` uses. */
export function paneBadgeLabel(paneIndex: number): string {
  return `P${paneIndex + 1}`;
}

/**
 * The settled row's third line: what this session's working tree is carrying.
 * `null` ⇒ there is nothing to say and the line is not rendered — a clean tree
 * is the normal state of a session you have finished with, and a row that says
 * "0 files" every time is the repetition 12b exists to remove.
 *
 * Note the design also draws a "ready to review" variant for a clean tree with
 * committed work. That needs a commits-ahead probe the roster does not run (see
 * GitBrief.ahead, which only `francois:project:repoBrief` produces), so a clean
 * tree renders no line at all rather than a claim this cannot substantiate.
 */
export interface WorkLine {
  added: number;
  deleted: number;
  note: string;
}

export function workLine(derived: SessionDerived | undefined): WorkLine | null {
  if (!derived) return null;
  const { fileCount, addedLines, deletedLines } = derived;
  if (fileCount === null || fileCount <= 0) return null;
  if (addedLines === null || deletedLines === null) return null;
  return {
    added: addedLines,
    deleted: deletedLines,
    note: `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`,
  };
}

/** Compact line count — the design's own `+1.2K` for four figures and up. */
export function formatLineCount(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1) : Math.round(k)}K`;
}

/** Fill fraction of the context bar, clamped to 0..1. 0 when there is no limit
 *  to measure against (an unknown window is not a full one). Legacy-runtime
 *  only — Pi's own occupancy comes from `rosterContextReadout` below. */
export function contextFraction(session: SessionMeta): number {
  if (session.contextLimitTokens <= 0) return 0;
  return Math.max(0, Math.min(1, session.contextUsedTokens / session.contextLimitTokens));
}

export interface RosterContextReadout {
  /** 0..1, clamped. */
  fraction: number;
  usedLabel: string;
  windowLabel: string;
}

/**
 * pi-models-metrics: "remove the use of the Claude context fallback for Pi"
 * (spec §6) — a Pi session's `contextUsedTokens`/`contextLimitTokens` are never
 * populated, so every roster figure for it comes ONLY from `session.metrics`.
 * `null` ⇒ render no bar at all: an unknown occupancy is neither a full one
 * nor an empty one (pi-models-metrics FR-7), same rule `contextFraction`
 * already applied to a legacy session with no window to measure against.
 */
export function rosterContextReadout(session: SessionMeta): RosterContextReadout | null {
  if (sessionIsRetired(session)) {
    const metrics = session.metrics;
    if (!metrics || metrics.contextTokens === null || metrics.contextWindow === null || metrics.contextWindow <= 0) return null;
    return {
      fraction: Math.max(0, Math.min(1, metrics.contextTokens / metrics.contextWindow)),
      usedLabel: formatContextTokens(metrics.contextTokens),
      windowLabel: formatContextTokens(metrics.contextWindow),
    };
  }
  if (session.contextLimitTokens <= 0) return null;
  return {
    fraction: contextFraction(session),
    usedLabel: formatContextTokens(session.contextUsedTokens),
    windowLabel: formatContextTokens(session.contextLimitTokens),
  };
}

/**
 * The RUNNING row's figure — unlike the settled rows it renders even with no
 * window to divide by (a raw used count still says something while a turn is
 * live). Byte-identical to the pre-feature ternary for every non-Pi session;
 * a Pi session with no context tokens reported yet reads as an em dash rather
 * than a fabricated 0 (FR-7).
 */
export function runningContextFigure(session: SessionMeta): string {
  if (sessionIsRetired(session)) {
    const metrics = session.metrics;
    if (!metrics || metrics.contextTokens === null) return UNKNOWN_METRIC;
    return metrics.contextWindow !== null && metrics.contextWindow > 0
      ? `${formatContextTokens(metrics.contextTokens)}/${formatContextTokens(metrics.contextWindow)}`
      : formatContextTokens(metrics.contextTokens);
  }
  return session.contextLimitTokens > 0
    ? `${formatContextTokens(session.contextUsedTokens)}/${formatContextTokens(session.contextLimitTokens)}`
    : formatContextTokens(session.contextUsedTokens);
}

/**
 * What a NEEDS YOU row says when there is no ask to answer inline: the first line of the failure, or
 * the pending question itself (FRAN-73) — `question` is null until the roster has read it.
 */
export function attentionNote(session: SessionMeta, question: string | null = null): string {
  if (session.status === 'error') return firstLine(session.errorMessage) ?? 'The turn failed.';
  if (session.status === 'awaiting_input') return question ?? 'Asked you a question.';
  return 'Waiting on an approval.';
}

function firstLine(text: string | undefined): string | null {
  return text?.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? null;
}

/** FRAN-69: how many blocks the diffstat draws. */
export const DIFF_BLOCKS = 5;

export type DiffBlock = 'add' | 'del' | 'none';

/**
 * The 5-block diffstat: additions first, in proportion. A side that changed at all keeps at least
 * one block, so a one-line deletion in a large diff still shows red. No counted line (a rename, a
 * binary file) draws five neutral blocks.
 */
export function diffBlocks(added: number, deleted: number): DiffBlock[] {
  const total = added + deleted;
  if (total <= 0) return Array<DiffBlock>(DIFF_BLOCKS).fill('none');
  const share = Math.round((added / total) * DIFF_BLOCKS);
  const adds = Math.min(deleted > 0 ? DIFF_BLOCKS - 1 : DIFF_BLOCKS, Math.max(added > 0 ? 1 : 0, share));
  return Array.from({ length: DIFF_BLOCKS }, (_, i) => (i < adds ? 'add' : 'del'));
}

/**
 * FRAN-67: what the approval card's pill reads. A shell command takes a `$` prompt; any other tool
 * names itself before what it acts on; an ask with nothing to show is the tool alone, an MCP tool
 * as `mcp  server · tool`.
 */
export function askPill(ask: PermissionAsk): { prefix: string | null; text: string } {
  const tool = ask.toolName.trim();
  const { code } = askLine(ask);
  if (tool === 'Bash' && code !== '') return { prefix: '$', text: code };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const name = mcp ? `${mcp[1]} · ${mcp[2]}` : tool || 'a tool';
  if (code !== '') return { prefix: name, text: code };
  return { prefix: mcp ? 'mcp' : null, text: name };
}
