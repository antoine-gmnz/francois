// FRAN-73 — the question a NEEDS YOU row quotes. It arrives live on `question.asked`; a session that
// was already waiting when the roster loaded has no event coming, so it is read off its transcript.

import type { SessionQuestion, SessionStatus } from '../../../contract/common';
import type { ConversationBlock } from '../../../contract/conversation-view';
import type { RosterQuestion } from '../../lib/rosterStore';

/** Blocks read back for a session restored while waiting: the pending card is at the tail. */
export const QUESTION_TAIL = 50;

/** The first question's text, on one line; null when there is none to quote. */
export function questionText(questions: readonly SessionQuestion[]): string | null {
  const text = questions[0]?.question.replace(/\s+/g, ' ').trim() ?? '';
  return text === '' ? null : text;
}

/** The newest question still pending in a transcript page. */
export function pendingQuestionIn(blocks: readonly ConversationBlock[]): RosterQuestion | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.kind !== 'question' || b.state !== 'pending') continue;
    const text = questionText(b.questions);
    return text === null ? null : { blockId: b.blockId, text };
  }
  return null;
}

const parked = (status: SessionStatus | undefined) => status === 'awaiting_input' || status === 'awaiting_approval';

/**
 * Whether a status change retires the question: the session stopped waiting. A move between the two
 * waiting states keeps it — an approval can be parked on top of a question still unanswered.
 */
export function retiresQuestion(prev: SessionStatus | undefined, next: SessionStatus): boolean {
  return parked(prev) && !parked(next);
}
