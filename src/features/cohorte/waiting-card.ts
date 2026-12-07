// cohorte-native-v4 FR-31 — what a waiting card shows and offers, as pure data.
//
// One table-driven function derives the card's KIND from the feature state;
// everything else (label, body lines, buttons) hangs off that kind. The mapping
// from Cohorte's (`waiting.code`, `waiting.word`, `checkpoint.kind`, `phase`)
// to a kind is an assumption the spec leaves open — see `cardKind`.
//
// A button is either a RELAY (one argv-only `cohorte_act` call) or a CONFIRM
// (the in-card confirmation strip: the user types Cohorte's `yes` themselves).
// No button here can produce that `yes`.

import type {
  CohorteAction,
  CohorteCheckpointKind,
  CohorteFeatureState,
  CohortePersonDecision,
  CohorteWaiting,
} from '../../../contract/cohorte-native-v4';
import type { AppError } from '../../../contract/common';

export type CardKind = CohorteCheckpointKind | 'lead' | 'merge' | 'elsewhere' | 'failed' | 'other' | 'none';
export type ActionTier = 'primary' | 'secondary' | 'danger';
export type NoteRule = 'none' | 'optional' | 'required';

export type CardRun =
  | { mode: 'relay'; build: (note: string) => CohorteAction }
  /** `decision` is fixed, or built from the reply box when the decision carries the user's words (CP2 reframe). */
  | { mode: 'confirm'; decision: CohortePersonDecision | ((note: string) => CohortePersonDecision) };

export interface CardAction {
  id: string;
  label: string;
  tier: ActionTier;
  note: NoteRule;
  run: CardRun;
}

const CP = /\bcp([0-4])\b/i;

/**
 * Assumed mapping (the spec does not give one):
 *  - code `none` / `elsewhere` / `error` / `lead` / `question` decide on their own
 *    (`question` is a CP2 parked question);
 *  - `checkpoint` and `person` read the open checkpoint's kind, else a `cpN` in
 *    Cohorte's `word`, else `merge` (word or phase `merging`), else CP4 for the
 *    acceptance/closing phases, else `other` (reason only, no buttons).
 */
export function cardKind(state: CohorteFeatureState): CardKind {
  const { waiting, feature } = state;
  switch (waiting.code) {
    case 'none':
      return 'none';
    case 'elsewhere':
      return 'elsewhere';
    case 'error':
      return 'failed';
    case 'lead':
      return 'lead';
    case 'question':
      return 'cp2';
    case 'checkpoint':
    case 'person': {
      if (feature.checkpoint) return feature.checkpoint.kind;
      const cp = CP.exec(waiting.word);
      if (cp) return `cp${cp[1]}` as CohorteCheckpointKind;
      if (/merg/i.test(waiting.word) || feature.phase === 'merging') return 'merge';
      if (feature.phase === 'closing' || /accept/i.test(waiting.word)) return 'cp4';
      return 'other';
    }
  }
}

export function cardLabel(kind: CardKind): string {
  switch (kind) {
    case 'elsewhere':
      return 'DRIVEN ELSEWHERE';
    case 'failed':
      return 'FAILED';
    case 'lead':
      return 'WAITING ON YOU · LEAD';
    case 'merge':
      return 'WAITING ON YOU · MERGE';
    case 'other':
    case 'none':
      return 'WAITING ON YOU';
    default:
      return `WAITING ON YOU · ${kind.toUpperCase()}`;
  }
}

/** The short ask a roster row carries ("T-42 · CP2 question"). */
export function askLine(state: CohorteFeatureState): string {
  const kind = cardKind(state);
  const id = state.feature.ticketId;
  switch (kind) {
    case 'cp2':
      return state.waiting.code === 'question' ? `${id} · CP2 question` : `${id} · CP2`;
    case 'lead':
      return `${id} · lead asks`;
    case 'merge':
      return `${id} · ready to merge`;
    case 'elsewhere':
      return `${id} · driven elsewhere`;
    case 'failed':
      return `${id} · failed`;
    case 'other':
    case 'none':
      return `${id} · waiting`;
    default:
      return `${id} · ${kind.toUpperCase()}`;
  }
}

/** One readable string per question; Cohorte's shape for them is not pinned, so anything is accepted. */
export function questionText(q: unknown): string {
  if (typeof q === 'string') return q;
  if (q && typeof q === 'object') {
    const o = q as Record<string, unknown>;
    for (const key of ['question', 'text', 'prompt', 'title']) if (typeof o[key] === 'string') return o[key] as string;
    try {
      return JSON.stringify(q);
    } catch {
      return String(q);
    }
  }
  return String(q);
}

/** The card's text: the reason, then one line per question. Never HTML — rendered as plain text. */
export function cardBody(state: CohorteFeatureState): string[] {
  const lines: string[] = [];
  const { waiting, feature } = state;
  if (waiting.reason) lines.push(waiting.reason);
  else if (feature.checkpoint?.reason) lines.push(feature.checkpoint.reason);
  for (const q of waiting.questions ?? []) lines.push(questionText(q));
  if (cardKind(state) === 'failed' && feature.error && !lines.includes(feature.error)) lines.push(feature.error);
  return lines;
}

// A detached drive that meets a security / irreversible / cost question parks
// at CP2 and takes the answer ONLY at an interactive `cohorte autopilot <id>`.
// cohorte ≥ 4.3.0 says so in a structured field (`waiting.answerAt ===
// 'terminal'`, read from `rest.answerAt` / `checkpoint.answerAt` by the core),
// which wins. cohorte 4.2.0 has no field — only its reason says "… is answered
// only at the terminal that runs it: run `cohorte autopilot <id>` in a
// terminal" — so without the field we still match that prose conservatively:
// either signal is enough; neither → the card is unchanged. Keep the fallback
// while 4.2.0 is in the supported range.
const AT_TERMINAL = [/answered only at the terminal/i, /run `cohorte autopilot\b/i];

/** Whether this CP2 waits on a question Cohorte answers only at a terminal (Continue would re-park it forever). */
export function answeredAtTerminal(state: CohorteFeatureState): boolean {
  if (cardKind(state) !== 'cp2') return false;
  if (state.waiting.answerAt === 'terminal') return true;
  const reasons = [state.waiting.reason, state.feature.checkpoint?.reason];
  return reasons.some((r) => typeof r === 'string' && AT_TERMINAL.some((re) => re.test(r)));
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/;
const shellArg = (arg: string): string => {
  if (SHELL_SAFE.test(arg)) return arg;
  // double quotes read the same in sh, PowerShell and cmd — unless the text needs escaping in sh
  if (!/["$`]/.test(arg)) return `"${arg}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
};

/** The command the user runs in a terminal to answer a terminal-only question. */
export function terminalCommand(ticket: string, root: string): string {
  return `cohorte autopilot ${shellArg(ticket)} --project ${shellArg(root)}`;
}

export function drivenByLine(waiting: CohorteWaiting): string {
  const d = waiting.driver;
  if (!d) return 'Driven elsewhere';
  return `Driven by ${d.by === 'ui' ? 'cohorte ui' : 'another terminal'} (pid ${d.pid})`;
}

const withNote = (note: string): { note?: string } => (note.trim() ? { note: note.trim() } : {});

const abandon = (kind: 'cp1-abandon' | 'cp2-abandon' | 'cp3-abandon', ticket: string): CardAction => ({
  id: 'abandon',
  label: 'Abandon…',
  tier: 'danger',
  note: 'none',
  run: { mode: 'confirm', decision: { kind, ticket } },
});

export interface CardActionOptions {
  /** CP2 parked on a question Cohorte answers only at a terminal (`answeredAtTerminal`): no Continue. */
  answeredAtTerminal?: boolean;
}

/** FR-31's buttons for a card kind. CP3 "Correct" is not representable in `CohorteAction` (cp1/cp2 only) and is omitted. */
export function cardActions(kind: CardKind, ticket: string, opts: CardActionOptions = {}): CardAction[] {
  switch (kind) {
    case 'lead':
      return [{ id: 'reply', label: 'Reply', tier: 'primary', note: 'required', run: { mode: 'relay', build: (note) => ({ verb: 'lead', ticket, note: note.trim() }) } }];
    case 'cp1':
      return [
        { id: 'approve', label: 'Approve', tier: 'primary', note: 'required', run: { mode: 'relay', build: (n) => ({ verb: 'checkpoint', ticket, cp: 'cp1', action: 'approve', ...withNote(n) }) } },
        { id: 'correct', label: 'Correct', tier: 'secondary', note: 'required', run: { mode: 'relay', build: (n) => ({ verb: 'checkpoint', ticket, cp: 'cp1', action: 'correct', ...withNote(n) }) } },
        abandon('cp1-abandon', ticket),
      ];
    case 'cp2': {
      const acts: CardAction[] = [
        { id: 'continue', label: 'Continue', tier: 'primary', note: 'required', run: { mode: 'relay', build: (n) => ({ verb: 'checkpoint', ticket, cp: 'cp2', action: 'continue', ...withNote(n) }) } },
        { id: 'correct', label: 'Correct', tier: 'secondary', note: 'required', run: { mode: 'relay', build: (n) => ({ verb: 'checkpoint', ticket, cp: 'cp2', action: 'correct', ...withNote(n) }) } },
        // cohorte 4.2.0 relays only continue/correct from a pipe: a reframe is the person's, typed `yes` in the strip.
        { id: 'reframe', label: 'Reframe…', tier: 'secondary', note: 'required', run: { mode: 'confirm', decision: (n) => ({ kind: 'cp2-reframe', ticket, note: n.trim() }) } },
        abandon('cp2-abandon', ticket),
      ];
      // Continue re-runs the detached drive, which asks again and re-parks: it can never get past this question.
      return opts.answeredAtTerminal ? acts.filter((a) => a.id !== 'continue') : acts;
    }
    case 'cp3':
      return [
        { id: 'approve', label: 'Approve and ship…', tier: 'primary', note: 'none', run: { mode: 'confirm', decision: { kind: 'cp3-approve', ticket } } },
        abandon('cp3-abandon', ticket),
      ];
    case 'cp0':
      return [
        { id: 'backlog', label: 'Move to backlog…', tier: 'primary', note: 'none', run: { mode: 'confirm', decision: { kind: 'cp0', ticket, to: 'backlog' } } },
        { id: 'reject', label: 'Reject…', tier: 'danger', note: 'none', run: { mode: 'confirm', decision: { kind: 'cp0', ticket, to: 'rejected' } } },
      ];
    case 'cp4':
      return [
        { id: 'accept', label: 'Accept…', tier: 'primary', note: 'none', run: { mode: 'confirm', decision: { kind: 'accept', ticket, verdict: 'ok' } } },
        { id: 'not-quite', label: 'Not quite…', tier: 'secondary', note: 'none', run: { mode: 'confirm', decision: { kind: 'accept', ticket, verdict: 'not-quite' } } },
      ];
    case 'merge':
      return [{ id: 'merge', label: 'Merge…', tier: 'primary', note: 'none', run: { mode: 'confirm', decision: { kind: 'merge', ticket } } }];
    case 'elsewhere':
      return [{ id: 'take-over', label: 'Take over…', tier: 'secondary', note: 'none', run: { mode: 'confirm', decision: { kind: 'take-over', ticket } } }];
    case 'failed':
      return [{ id: 'retry', label: 'Retry', tier: 'primary', note: 'none', run: { mode: 'relay', build: () => ({ verb: 'autopilot', ticket }) } }];
    default:
      return [];
  }
}

/** The decision a confirm button starts, with the reply box's current text. */
export function decisionFor(run: Extract<CardRun, { mode: 'confirm' }>, note: string): CohortePersonDecision {
  return typeof run.decision === 'function' ? run.decision(note) : run.decision;
}

/** Whether `action` may run with the reply box's current text. */
export function canRun(action: CardAction, note: string): boolean {
  return action.note !== 'required' || note.trim() !== '';
}

/** Whether the card shows a reply box at all (any action takes a note). */
export function takesNote(actions: readonly CardAction[]): boolean {
  return actions.some((a) => a.note !== 'none');
}

/** The inline error under the buttons for a failed `cohorte_act`. */
export function actErrorMessage(error: AppError): string {
  const d = (error.detail ?? {}) as { by?: string; pid?: number };
  if (error.code === 'COHORTE_DRIVEN_ELSEWHERE') {
    return `Driven by ${d.by === 'ui' ? 'cohorte ui' : 'another terminal'}${typeof d.pid === 'number' ? ` (pid ${d.pid})` : ''} — take over to act.`;
  }
  if (error.code === 'COHORTE_PERSON_ONLY') return 'Cohorte wants this decision confirmed by you — use the confirmation button.';
  if (error.code === 'COHORTE_CLI_TIMEOUT') return 'Cohorte did not answer in time. Nothing was changed that we know of — check the feature and retry.';
  return error.message;
}
