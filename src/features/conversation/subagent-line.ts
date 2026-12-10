// FRAN-47 (TC-6) — subagent dispatches read as ONE line, not one card each
// (Figma "T1 · Transcript / Calm", 360:36600): the provider marks, `N subagents`,
// `name on Provider · …`, then `View →`. Pure; SubagentLine.tsx renders it.
//
// Turn.tsx still renders one `SubagentBanner` per subagent block. Rather than
// regroup there, the transcript computes the RUNS once (`subagentRuns`) and the
// first block of a run draws the whole line while the others draw nothing — so
// the turn's block list, and the step count its header derives from it, are
// untouched.

import type { AgentInfo } from '../../../contract/common';
import type { SubagentConversationBlock } from '../../../contract/conversation-view';
import type { TranscriptItem } from './transcript-turns';

/** A subagent block's place in its run: the lead carries every member. */
export type SubagentRunSlot = { lead: true; members: SubagentConversationBlock[] } | { lead: false };

/**
 * Consecutive subagent blocks of one turn form a run. Anything else between two
 * dispatches (a tool call, prose) ends it — the line sits where the dispatches
 * happened, so a run never jumps over what the reply did in between.
 */
export function subagentRuns(items: readonly TranscriptItem[]): Map<string, SubagentRunSlot> {
  const out = new Map<string, SubagentRunSlot>();
  for (const item of items) {
    if (item.kind !== 'turn') continue;
    let members: SubagentConversationBlock[] | null = null;
    for (const b of item.blocks) {
      if (b.kind !== 'subagent') {
        members = null;
        continue;
      }
      if (members === null) {
        members = [b];
        out.set(b.blockId, { lead: true, members });
      } else {
        members.push(b);
        out.set(b.blockId, { lead: false });
      }
    }
  }
  return out;
}

/** `2 subagents` + `test-writer on Claude · reviewer on Claude`. */
export function subagentLineText(names: readonly string[], providerLabel: string): { count: string; list: string } {
  const n = names.length;
  return {
    count: `${n} ${n === 1 ? 'subagent' : 'subagents'}`,
    list: names.map((name) => `${name} on ${providerLabel}`).join(' · '),
  };
}

/**
 * The agents a run's `View →` opens. A dispatch block carries only the agent's
 * NAME (the registry mints a uuid), so the k-th dispatch of a name is matched to
 * the k-th agent of that name in start order. An unmatched name stays null — a
 * wrong tab is worse than none.
 */
export function resolveSubagentRefs(names: readonly string[], agents: readonly AgentInfo[]): (AgentInfo | null)[] {
  const byName = new Map<string, AgentInfo[]>();
  for (const a of [...agents].sort((x, y) => x.startedAt - y.startedAt)) {
    const list = byName.get(a.name);
    if (list) list.push(a);
    else byName.set(a.name, [a]);
  }
  const taken = new Map<string, number>();
  return names.map((name) => {
    const k = taken.get(name) ?? 0;
    taken.set(name, k + 1);
    return byName.get(name)?.[k] ?? null;
  });
}
