// jira-tickets FR-25c (JI-6) — which transcript block is a ticket session's BRIEF. Positional,
// never by parsing its text: the FIRST user block of a session that carries `ticket` (jira_start
// sends the brief as that first turn). Only decidable when the transcript's start is held — while
// older pages remain on disk (`hasMore`) the first held user block may not be the first one.

import type { ConversationBlock } from '../../../contract/conversation-view';

export function briefBlockId(blocks: readonly ConversationBlock[], hasTicket: boolean, hasMore: boolean): string | null {
  if (!hasTicket || hasMore) return null;
  return blocks.find((b) => b.kind === 'user')?.blockId ?? null;
}
