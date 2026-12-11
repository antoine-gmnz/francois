import { describe, expect, it } from 'vitest';
import type { SessionMeta, SessionStatus } from '../../../contract/common';
import { fleetPulse } from './fleet-pulse';
import { groupSessionsByState } from './state-groups';

const s = (id: string, status: SessionStatus) => ({ id, status }) as unknown as SessionMeta;
const counts = (sessions: SessionMeta[], unseen: Record<string, true> = {}, orphans = 0) =>
  Object.fromEntries(fleetPulse(groupSessionsByState(sessions, unseen), unseen, orphans).map((x) => [x.key, x.count]));

describe('fleetPulse', () => {
  const fleet = [s('a', 'awaiting_approval'), s('b', 'error'), s('c', 'running'), s('d', 'idle'), s('e', 'idle'), s('f', 'done')];

  it('partitions the sessions in view: a new one is not also idle, archived takes no width', () => {
    expect(counts(fleet, { d: true })).toEqual({ attention: 2, running: 1, fresh: 1, idle: 1 });
  });

  it('counts waiting Cohorte features with no session among what needs you', () => {
    expect(counts([], {}, 2).attention).toBe(2);
  });

  it('is all zeros on an empty scope', () => {
    expect(counts([])).toEqual({ attention: 0, running: 0, fresh: 0, idle: 0 });
  });

  it('an unseen mark on a session that moved on is not new', () => {
    expect(counts([s('c', 'running')], { c: true })).toMatchObject({ running: 1, fresh: 0 });
  });

  it('sends a click on new to IDLE, where those rows lead', () => {
    expect(fleetPulse([], {}).map((x) => x.band)).toEqual(['attention', 'running', 'idle', 'idle']);
  });
});
