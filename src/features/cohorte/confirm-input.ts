// cohorte-native-v4 FR-15/FR-16 — the ONE place a confirmation PTY is written to.
//
// The only caller of `submitTyped` is the strip's typed-answer field, on a user
// `keydown Enter`, with the field's value as typed. There is no default value, no
// canned answer and no programmatic submit anywhere in the app; a test greps the
// source for the callers of both this and the API wrapper.

import { cohorteConfirmInput } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { isValidConfirmInput } from './confirm';

export type SubmitResult = { ok: true } | { ok: false; message: string };

export async function submitTyped(root: string, confirmId: string, typed: string): Promise<SubmitResult> {
  if (!isValidConfirmInput(typed)) return { ok: false, message: 'Type your answer first (printable text, up to 256 characters).' };
  useCohorteStore.getState().markSubmitted(root);
  const res = await cohorteConfirmInput({ confirmId, text: typed }).catch(() => null);
  if (!res) return { ok: false, message: 'Could not reach the core.' };
  return res.ok ? { ok: true } : { ok: false, message: res.error.code === 'COHORTE_CONFIRM_GONE' ? 'That confirmation has already ended.' : res.error.message };
}
