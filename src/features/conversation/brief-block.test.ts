import { describe, expect, it } from 'vitest';
import type { ConversationBlock } from '../../../contract/conversation-view';
import { briefBlockId } from './brief-block';

const user = (blockId: string) => ({ kind: 'user', blockId, text: 't' }) as unknown as ConversationBlock;
const reply = (blockId: string) => ({ kind: 'assistant', blockId, text: 'r' }) as unknown as ConversationBlock;

describe('briefBlockId (jira-tickets FR-25c)', () => {
  it('is the first user block of a ticket session', () => {
    expect(briefBlockId([reply('a'), user('u1'), user('u2')], true, false)).toBe('u1');
  });
  it('is none without a ticket, or while the transcript start is not held', () => {
    expect(briefBlockId([user('u1')], false, false)).toBeNull();
    expect(briefBlockId([user('u1')], true, true)).toBeNull();
    expect(briefBlockId([reply('a')], true, false)).toBeNull();
  });
});
