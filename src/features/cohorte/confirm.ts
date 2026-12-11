// cohorte-native-v4 FR-32 — the in-card confirmation strip's pure half.
//
// The strip shows Cohorte's own prompt from a core-owned PTY and takes ONE kind
// of input: text the user typed. Nothing here ever computes an answer — there
// is deliberately no function from a prompt to a reply. (FR-16)

import type { CohortePersonDecision } from '../../../contract/cohorte-native-v4';

export const MAX_CONFIRM_INPUT = 256;
/** FR-14: no input for this long and the core kills the PTY. */
export const CONFIRM_IDLE_MS = 5 * 60_000;
/** FR-32: a clean exit shows the result this long, then collapses. */
export const CONFIRM_RESULT_MS = 3_000;

// CSI sequences, OSC sequences (BEL or ST terminated), and bare two-byte escapes.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** Strip ANSI + carriage returns. Apply to the ACCUMULATED text, not per chunk: an escape can straddle two chunks. */
export function plainOutput(raw: string): string {
  return raw.replace(ANSI, '').replace(/\r\n?/g, '\n');
}

export function lastLines(raw: string, n: number): string[] {
  return plainOutput(raw)
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l !== '')
    .slice(-n);
}

/** FR-15's gate, mirrored client-side: non-empty, ≤ 256 chars, printable only (no control bytes, no CR/LF). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
export function isValidConfirmInput(text: string): boolean {
  return text.length > 0 && text.length <= MAX_CONFIRM_INPUT && !CONTROL.test(text);
}

export type ConfirmOutcome = 'running' | 'done' | 'declined' | 'timed-out';

/**
 * `confirm.exited` carries only an exit code, so a timeout cannot be told apart
 * from Cohorte declining. ASSUMPTION: a non-zero exit with nothing ever typed,
 * after at least the idle window, is the timeout.
 */
export function confirmOutcome(p: { exitCode: number | null; submitted: boolean; elapsedMs: number }): ConfirmOutcome {
  if (p.exitCode === null) return 'running';
  if (p.exitCode === 0) return 'done';
  if (!p.submitted && p.elapsedMs >= CONFIRM_IDLE_MS - 1_000) return 'timed-out';
  return 'declined';
}

/** The button label / strip heading for a decision. */
export function decisionLabel(d: CohortePersonDecision): string {
  switch (d.kind) {
    case 'cp0':
      return d.to === 'backlog' ? `Move ${d.ticket} to backlog` : `Reject ${d.ticket}`;
    case 'abandon':
    case 'cp1-abandon':
    case 'cp2-abandon':
    case 'cp3-abandon':
      return `Abandon ${d.ticket}`;
    case 'cp2-reframe':
      return `Reframe ${d.ticket}`;
    case 'cp3-approve':
      return `Approve and ship ${d.ticket}`;
    case 'merge':
      return `Merge ${d.ticket}`;
    case 'accept':
      return d.verdict === 'ok' ? `Accept ${d.ticket}` : `Send ${d.ticket} back`;
    case 'take-over':
      return `Take over ${d.ticket}`;
  }
}
