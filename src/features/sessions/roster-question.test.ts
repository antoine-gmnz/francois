import { describe, expect, it } from 'vitest';
import type { ConversationBlock } from '../../../contract/conversation-view';
import { pendingQuestionIn, questionText, retiresQuestion } from './roster-question';

const q = (question: string) => ({ question, header: 'h', options: [], multiSelect: false });
const block = (blockId: string, state: 'pending' | 'answered', text: string) =>
  ({ kind: 'question', blockId, state, isStreaming: state === 'pending', questions: [q(text)] }) as ConversationBlock;

describe('questionText', () => {
  it('takes the first question, on one line', () => {
    expect(questionText([q('Which base\n  branch?'), q('And then?')])).toBe('Which base branch?');
  });

  it('is null with nothing to quote', () => {
    expect(questionText([])).toBeNull();
    expect(questionText([q('  ')])).toBeNull();
  });
});

describe('pendingQuestionIn — a session restored while waiting', () => {
  it('finds the newest question still pending', () => {
    const blocks = [block('q1', 'answered', 'old'), block('q2', 'pending', 'Deploy where?'), { kind: 'user', blockId: 'u', isStreaming: false, text: 'x' } as ConversationBlock];
    expect(pendingQuestionIn(blocks)).toEqual({ blockId: 'q2', text: 'Deploy where?' });
  });

  it('is null when every question was answered', () => {
    expect(pendingQuestionIn([block('q1', 'answered', 'old')])).toBeNull();
  });
});

describe('retiresQuestion', () => {
  it('clears once the session stops waiting', () => {
    expect(retiresQuestion('awaiting_input', 'running')).toBe(true);
    expect(retiresQuestion('awaiting_input', 'idle')).toBe(true);
  });

  it('keeps it under an approval parked on top, and while it is arriving', () => {
    expect(retiresQuestion('awaiting_input', 'awaiting_approval')).toBe(false);
    expect(retiresQuestion('running', 'awaiting_input')).toBe(false);
    expect(retiresQuestion('running', 'running')).toBe(false);
  });
});
