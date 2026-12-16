// jira-epic-cohorte FR-40 (cohorte-native-v4 FR-14, FR-32) — one confirmation strip per cohorte
// root. While one is open, a button that would open another there is disabled and says why, with
// the words below (brief 74c). `COHORTE_CONFIRM_BUSY` is never shown as a failure.
//
// Shared on purpose: the cohorte view (`startConfirm`), the CP0 sitting of an epic and the fleet's
// cards (FRAN-112) read the same rule and the same line.

import type { AppError } from '../../contract/common';

/** What the rule reads of the root's open confirmation (cohorteStore `confirms[root]`). */
export interface OpenConfirmLike {
  /** cohorte's ticket id. */
  ticket: string;
  /** null while the PTY runs. */
  exitCode: number | null;
}

/**
 * The confirmation that stops `ticket` from opening its own on this root, or null. A finished one
 * never blocks (its result was shown), and the same ticket is not blocked: it goes back to its strip.
 */
export function confirmLock(open: OpenConfirmLike | undefined, ticket: string): { ticket: string } | null {
  if (!open || open.exitCode !== null || open.ticket === ticket) return null;
  return { ticket: open.ticket };
}

/** `name`: the Jira key when the ticket has one, else cohorte's id. */
export function confirmLockLine(name: string): string {
  return `A confirmation for ${name} is still open — finish or cancel it first.`;
}

export function isConfirmBusy(e: AppError | null | undefined): boolean {
  return e?.code === 'COHORTE_CONFIRM_BUSY';
}
