import { describe, expect, it } from 'vitest';
import type { CohorteWaitingCode } from '../../../contract/cohorte-native-v4';
import { featureState } from './cohorte.testutil';
import { noticeFor } from './notify';

const ev = (code: CohorteWaitingCode, previousWaiting: CohorteWaitingCode | null, word = '') =>
  ({ type: 'feature.changed', root: '/r', previousWaiting, state: featureState({ code, word }) }) as const;

describe('noticeFor', () => {
  it('notifies on a transition into a question, with the cue', () => {
    expect(noticeFor(ev('question', 'none'))).toEqual({ body: 'Cohorte — T-42 asks a question', class: 'attention', ticket: 'T-42', cue: true });
  });

  it('notifies on lead and checkpoint', () => {
    expect(noticeFor(ev('lead', 'none'))?.body).toMatch(/lead has a question on T-42/);
    expect(noticeFor(ev('checkpoint', null, 'cp3'))?.body).toBe('Cohorte — T-42 is at CP3');
    expect(noticeFor(ev('checkpoint', 'none', 'weird'))?.body).toBe('Cohorte — T-42 is waiting on you');
  });

  it('a failure notifies without the attention cue', () => {
    expect(noticeFor(ev('error', 'none'))).toMatchObject({ body: 'Cohorte — T-42 failed', class: 'turnDone', cue: false });
  });

  it('a dead driver asks for you, with the cue', () => {
    expect(noticeFor(ev('lost', 'none', 'lost'))).toEqual({ body: 'Cohorte — the driver of T-42 stopped', class: 'attention', ticket: 'T-42', cue: true });
  });

  it('stays quiet when nothing changed or the feature is not blocked on you', () => {
    expect(noticeFor(ev('question', 'question'))).toBeNull();
    expect(noticeFor(ev('none', 'question'))).toBeNull();
    expect(noticeFor(ev('elsewhere', 'none'))).toBeNull();
    expect(noticeFor(ev('person', 'none'))).toBeNull();
  });
});
