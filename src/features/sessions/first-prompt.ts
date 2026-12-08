// The New task dialog's first message — shared by both of its modes (a task's
// prompt, an orchestrator's goal — orchestrator-session FR-4).

import { sessionSend } from '../../lib/api';
import { setDraft } from '../../lib/composer-draft';
import { recordSent } from '../../lib/message-history';
import { parkPrompt, resolvePrompt } from '../../lib/pending-queue';

/**
 * Send the task's prompt as the new session's first message. Parked in the
 * pending queue first — the core mints the transcript block when the turn
 * begins, and message.user resolves the entry — so it is visible at once. A
 * failed send hands the text to the composer's draft instead of losing it; the
 * session itself stays.
 */
export async function sendFirstPrompt(sessionId: string, text: string): Promise<void> {
  const blockId = crypto.randomUUID();
  parkPrompt(sessionId, blockId, text);
  const res = await sessionSend(sessionId, blockId, text).catch(() => null);
  if (res?.ok) {
    recordSent(sessionId, text);
    return;
  }
  resolvePrompt(sessionId, blockId);
  setDraft(sessionId, text);
}
