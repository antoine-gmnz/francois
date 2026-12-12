// FRAN-87 — the steps a running fleet card shows: the tools in flight, and the last two to finish
// with a short result. Pure; the roster slice holds one `SessionSteps` per session and
// useSessionFleetSync feeds it. A function hands back the very object it was given when nothing
// changed, which is what keeps one session's stream from redrawing another's card.
//
// Only a session's own calls are here: a subagent's reach the webview as `agent.step`.

import type { BlockId, ToolResultTone } from '../../contract/common';
import { isSubagentTool } from '../../contract/conversation-view';
import { formatStepElapsed, isFailedMeta, isShellTool, toolResultChips, type ToolChip } from './tool-step';

/** How many finished steps a session keeps. */
const SETTLED_KEPT = 2;

/** A summary can be a whole heredoc; this is far past what a card shows or a tooltip needs. */
const TARGET_MAX = 200;

export interface RunningStep {
  blockId: BlockId;
  tool: string;
  target: string;
  /** Epoch ms it started; null once an approval stood in its way, so the wait is never timed as work. */
  at: number | null;
}

export interface SettledStep {
  blockId: BlockId;
  tool: string;
  target: string;
  /** Empty when the result is unknown, or says no more than "done". */
  result: ToolChip[];
}

export interface SessionSteps {
  /** Start order. Calls can run in parallel. */
  running: RunningStep[];
  /** The order they finished in, two at most. */
  settled: SettledStep[];
}

export const NO_STEPS: SessionSteps = { running: [], settled: [] };

/** The step in flight: the last one started. */
export function liveStep(steps: SessionSteps | undefined): RunningStep | undefined {
  return steps?.running[steps.running.length - 1];
}

export function startStep(steps: SessionSteps, call: { blockId: BlockId; tool: string; summary: string }, now: number): SessionSteps {
  const tool = call.tool.trim();
  if (tool === '') return steps;
  const target = call.summary.replace(/\s+/g, ' ').trim().slice(0, TARGET_MAX);
  const known = steps.running.find((s) => s.blockId === call.blockId);
  const step: RunningStep = { blockId: call.blockId, tool, target, at: known ? known.at : now };
  return { ...steps, running: known ? steps.running.map((s) => (s === known ? step : s)) : [...steps.running, step] };
}

/** A call whose start was not seen (the window loaded since) names neither tool nor target: skipped. */
export function settleStep(steps: SessionSteps, end: { blockId: BlockId; meta: string; tone?: ToolResultTone }, now: number): SessionSteps {
  const step = steps.running.find((s) => s.blockId === end.blockId);
  if (!step) return steps;
  const running = steps.running.filter((s) => s !== step);
  // A dispatch is no step of its own: the subagent dots show it, and its result is prose.
  if (isSubagentTool(step.tool)) return { ...steps, running };
  const { blockId, tool, target } = step;
  const ranMs = step.at === null ? 0 : now - step.at;
  const settled = [...steps.settled, { blockId, tool, target, result: stepResult(tool, end.meta, end.tone, ranMs) }];
  return { running, settled: settled.slice(-SETTLED_KEPT) };
}

/** An approval parked the session. Nothing says which call it holds, so none in flight keeps its clock. */
export function parkSteps(steps: SessionSteps): SessionSteps {
  if (steps.running.every((s) => s.at === null)) return steps;
  return { ...steps, running: steps.running.map((s) => ({ ...s, at: null })) };
}

/** The turn is over: what was still in flight will never report. */
export function stopSteps(steps: SessionSteps): SessionSteps {
  return steps.running.length === 0 ? steps : { ...steps, running: [] };
}

/** The metas that leave a command's duration as the more telling figure. */
const PLAIN_END = /^(done|\d+ lines?)$/;

function stepResult(tool: string, meta: string, tone: ToolResultTone | undefined, ranMs: number): ToolChip[] {
  if (tone === 'hookRefusal') return [{ tone: 'error', text: 'refused by hook', title: meta }];
  if (tone === 'error' || isFailedMeta(meta)) return [{ tone: 'error', text: meta || 'failed' }];
  if (isShellTool(tool) && PLAIN_END.test(meta) && ranMs >= 1000) return [{ tone: 'plain', text: formatStepElapsed(ranMs) }];
  return meta === 'done' ? [] : toolResultChips(meta);
}
