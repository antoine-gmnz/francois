// FRAN-77 (CL-2) — a CP2 question's options as choices, as pure data.
//
// `waiting.questions` is `unknown[]`: the core copies Cohorte's `waiting[].questions[]`
// items verbatim. The `{ question, header, options[], multiSelect }` shape read here comes
// from the SYNTHETIC fixture `status-question.synthetic.json` only — it has not been seen on a
// real cohorte 4.3 CP2. Anything else stays the plain text line it was before.

import type { CohorteQuestion } from '../../../contract/cohorte-native-v4';
import { questionText, type CardAction } from './waiting-card';

export type QuestionItem = { kind: 'choice'; question: CohorteQuestion } | { kind: 'text'; text: string };

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function asChoice(raw: unknown): CohorteQuestion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!nonEmpty(o.question) || !Array.isArray(o.options) || o.options.length === 0) return null;
  const options: CohorteQuestion['options'] = [];
  for (const opt of o.options) {
    if (!opt || typeof opt !== 'object') return null;
    const { label, description } = opt as Record<string, unknown>;
    if (!nonEmpty(label)) return null;
    options.push({ label, description: typeof description === 'string' && description !== '' ? description : null });
  }
  return { question: o.question, header: nonEmpty(o.header) ? o.header : null, multiSelect: o.multiSelect === true, options };
}

/** CL-2 FR-9 — one item per entry: a choice when the shape is the known one, today's text line otherwise. */
export function readQuestions(raw: readonly unknown[] | null | undefined): QuestionItem[] {
  return (raw ?? []).map((q) => {
    const choice = asChoice(q);
    return choice ? { kind: 'choice', question: choice } : { kind: 'text', text: questionText(q) };
  });
}

/** The choice questions among `items`, in order — what the pick indexes refer to. */
export function choicesOf(items: readonly QuestionItem[]): CohorteQuestion[] {
  return items.flatMap((i) => (i.kind === 'choice' ? [i.question] : []));
}

/** Picked option labels per choice question (index into `choicesOf`). */
export type Picks = Readonly<Record<number, readonly string[]>>;

/** A single-select pick replaces the question's pick; a multi-select one toggles the label. */
export function pickOption(picks: Picks, q: number, label: string, multi: boolean): Picks {
  const current = picks[q] ?? [];
  const next = multi ? (current.includes(label) ? current.filter((l) => l !== label) : [...current, label]) : [label];
  return { ...picks, [q]: next };
}

export function isChosen(picks: Picks, q: number, label: string): boolean {
  return (picks[q] ?? []).includes(label);
}

/** CL-2 FR-11 — `"<option> — <words>"`; several questions joined by `; `, a multi-select's labels by `, `. */
export function composeNote(picks: Picks, questions: readonly CohorteQuestion[], words: string): string {
  // only labels that are still options of that question — a stale pick is never sent
  const chosen = questions.map((q, i) => (picks[i] ?? []).filter((l) => q.options.some((o) => o.label === l)).join(', ')).filter(Boolean);
  const w = words.trim();
  if (chosen.length === 0) return w;
  return `${chosen.join('; ')} — ${w}`;
}

/** The note an action sends: only Continue carries the pick — Correct and Reframe are the person's own words. */
export function noteFor(action: CardAction, picks: Picks, questions: readonly CohorteQuestion[], words: string): string {
  return action.id === 'continue' ? composeNote(picks, questions, words) : words;
}

/** Identifies a question set, so picks made for one never carry over to the next. */
export function choicesSignature(questions: readonly CohorteQuestion[]): string {
  return JSON.stringify(questions.map((q) => [q.question, q.multiSelect, q.options.map((o) => o.label)]));
}

/** The picks held for `sig`; none when they were made for another question set. */
export function picksFor(held: { sig: string; picks: Picks }, sig: string): Picks {
  return held.sig === sig ? held.picks : {};
}

/**
 * The run record's questions still worth a picker of their own: the ones the card does not
 * already show as choices. Two pickers for one question would write the answer twice.
 */
export function askedBesideChoices(asked: CohorteQuestion[] | null, choices: readonly CohorteQuestion[]): CohorteQuestion[] | null {
  if (!asked) return null;
  const shown = new Set(choices.map((q) => q.question.trim()));
  const rest = asked.filter((q) => !shown.has(q.question.trim()));
  return rest.length > 0 ? rest : null;
}
