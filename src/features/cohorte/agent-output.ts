// cohorte-native-v4 FR-34 (agent output) — what an agent run said, as pure data:
// the question it is still waiting on, how a picked option lands in the reply
// box, and the run folded into readable items (tool calls grouped).

import type { CohorteFeature, CohorteQuestion, CohorteRun, CohorteRunEntry } from '../../../contract/cohorte-native-v4';

/** The questions the run asked last and nobody has answered yet; `null` when none wait. */
export function pendingQuestions(run: CohorteRun | null | undefined): CohorteQuestion[] | null {
  if (!run) return null;
  for (let i = run.entries.length - 1; i >= 0; i--) {
    const e = run.entries[i];
    if (e.kind === 'reply') return null;
    if (e.kind === 'question') return e.questions;
  }
  return null;
}

export interface PendingApproval {
  tool: string;
  command: string | null;
}

/**
 * What a tool ask wanted to run. Cohorte summarises a tool it does not know (PowerShell)
 * as its raw JSON input, cut at some length: read `command` out of it, else keep it as is.
 */
export function askedCommand(summary: string | null): string | null {
  const m = /^\{"command":"((?:[^"\\]|\\.)*)/.exec(summary ?? '');
  if (!m) return summary;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return summary;
  }
}

/** The permission a run stopped on because nobody could answer it; `null` while it runs or once replied. */
export function pendingApproval(run: CohorteRun | null | undefined): PendingApproval | null {
  if (!run || run.status === 'running') return null;
  for (let i = run.entries.length - 1; i >= 0; i--) {
    const e = run.entries[i];
    if (e.kind === 'reply') return null;
    if (e.kind === 'approval' && e.decision === null) return { tool: e.tool, command: askedCommand(e.summary) };
  }
  return null;
}

/** The label a question goes by in the reply: its header, else its text. */
export function questionKey(q: CohorteQuestion): string {
  return (q.header ?? q.question).trim();
}

/**
 * The reply box after picking `label` for `q`: the question's own line
 * (`Header: label`) is written or replaced — or, for a multi-select, the label is
 * toggled in that line's list. Everything else the person typed is kept.
 */
export function withPick(draft: string, q: CohorteQuestion, label: string): string {
  const key = questionKey(q);
  const prefix = `${key}: `;
  const lines = draft === '' ? [] : draft.split('\n');
  const at = lines.findIndex((l) => l.startsWith(prefix));
  let value = label;
  if (q.multiSelect && at >= 0) {
    const picked = lines[at].slice(prefix.length).split(', ').filter(Boolean);
    const next = picked.includes(label) ? picked.filter((p) => p !== label) : [...picked, label];
    if (next.length === 0) {
      lines.splice(at, 1);
      return lines.join('\n');
    }
    value = next.join(', ');
  }
  if (at >= 0) lines[at] = prefix + value;
  else {
    // after the other answer lines, before free text the person wrote below them
    let insert = 0;
    while (insert < lines.length && /^[^:\n]{1,60}: /.test(lines[insert])) insert++;
    lines.splice(insert, 0, prefix + value);
  }
  return lines.join('\n');
}

/** Whether `label` is currently picked for `q` in the reply box. */
export function isPicked(draft: string, q: CohorteQuestion, label: string): boolean {
  const prefix = `${questionKey(q)}: `;
  const line = draft.split('\n').find((l) => l.startsWith(prefix));
  if (!line) return false;
  const value = line.slice(prefix.length);
  // a single-select label may itself hold ", " — only a multi-select line is a list
  return q.multiSelect ? value.split(', ').includes(label) : value === label;
}

export type OutputItem =
  | { kind: 'text'; key: string; at: number; text: string }
  | { kind: 'question'; key: string; at: number; questions: CohorteQuestion[]; answered: boolean }
  | { kind: 'reply'; key: string; at: number; text: string }
  | { kind: 'tools'; key: string; at: number; calls: { name: string; summary: string | null }[] }
  | { kind: 'approval'; key: string; at: number; tool: string; command: string | null; decision: string | null }
  | { kind: 'result'; key: string; at: number; ok: boolean; costUsd: number | null; asked: boolean };

/** The run as items to read: consecutive tool calls fold into one group. */
export function outputItems(entries: readonly CohorteRunEntry[]): OutputItem[] {
  const items: OutputItem[] = [];
  entries.forEach((e, i) => {
    const key = `${i}`;
    if (e.kind === 'tool') {
      const last = items[items.length - 1];
      if (last?.kind === 'tools') last.calls.push({ name: e.name, summary: e.summary });
      else items.push({ kind: 'tools', key, at: e.at, calls: [{ name: e.name, summary: e.summary }] });
      return;
    }
    if (e.kind === 'question') {
      const answered = entries.slice(i + 1).some((x) => x.kind === 'reply');
      items.push({ kind: 'question', key, at: e.at, questions: e.questions, answered });
      return;
    }
    if (e.kind === 'approval') {
      items.push({ kind: 'approval', key, at: e.at, tool: e.tool, command: askedCommand(e.summary), decision: e.decision });
      return;
    }
    if (e.kind === 'result') {
      // a turn that ends right after a question ended to ask, not because it failed
      const prev = entries[i - 1];
      items.push({ kind: 'result', key, at: e.at, ok: e.ok, costUsd: e.costUsd, asked: prev?.kind === 'question' });
      return;
    }
    items.push({ ...e, key });
  });
  return items;
}

/** Tool names in a group, most frequent first: "Read ×6 · Grep ×3 · Edit". */
export function toolsLine(calls: readonly { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([n, c]) => (c > 1 ? `${n} ×${c}` : n))
    .join(' · ');
}

export interface RunChoice {
  runId: string;
  label: string;
}

/** The runs a feature has records for — the lead first, then each stage's — without repeats. */
export function runChoices(f: CohorteFeature): RunChoice[] {
  const out: RunChoice[] = [];
  const add = (runId: string | null | undefined, label: string) => {
    if (runId && !out.some((c) => c.runId === runId)) out.push({ runId, label });
  };
  add(f.leadRunId, 'lead');
  for (const s of f.stages ?? []) add(s.runId, s.stage);
  add(f.currentRunId, 'current');
  return out;
}

/** The run to open first: the one running now, else the lead's. */
export function defaultRun(f: CohorteFeature): string | null {
  return f.currentRunId ?? f.leadRunId ?? null;
}
