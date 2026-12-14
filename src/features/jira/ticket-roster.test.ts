// jira-tickets FR-25 / FR-25b (JI-6) — the roster's ticket words and its Jira gate.

import { describe, expect, it } from 'vitest';
import type { JiraConnection, JiraSettings, TicketWork } from '../../../contract/jira-tickets';
import { criteriaCount, formatActiveMs, noTicketLine, pickUpCountLabel, rosterTicketMode, ticketActiveMs, ticketSecondLine } from './ticket-roster';

const settings: JiraSettings = {
  enabled: true,
  mappings: [{ jiraProjectKey: 'ORB', projectId: 'p1' }],
  jql: 'x',
  branchTemplate: '{type}/{key}-{slug}',
  sessionNameTemplate: '{slug}',
  writes: { startTransition: true, handBackTransition: true, handBackComment: true, worklog: false },
  connections: [],
};
const conn = (state: JiraConnection['state']): JiraConnection[] => [
  { id: 'a', label: 'acme', state, transport: 'rest', site: 'acme.atlassian.net', email: 'me@acme.io', checkedAt: 1 },
];

function work(over: Partial<TicketWork> = {}): TicketWork {
  return { ticketId: '1', key: 'ORB-412', sessionIds: ['s'], criteria: [], activeMs: 0, pr: null, lastWrites: [], ...over };
}

describe('rosterTicketMode — the roster is unchanged until Jira is set up', () => {
  it('is off unhydrated, on default settings (no mapping), and when turned off', () => {
    expect(rosterTicketMode({ settings: null, connections: null })).toBe(false);
    expect(rosterTicketMode({ settings: { ...settings, mappings: [] }, connections: null })).toBe(false);
    expect(rosterTicketMode({ settings: { ...settings, enabled: false }, connections: conn('connected') })).toBe(false);
  });
  it('is off when a probe that ran is not connected', () => {
    for (const s of ['signed-out', 'error'] as const) {
      expect(rosterTicketMode({ settings, connections: conn(s) })).toBe(false);
    }
    expect(rosterTicketMode({ settings, connections: [] })).toBe(false);
  });
  it('is on with a mapping, connected or not yet probed', () => {
    expect(rosterTicketMode({ settings, connections: null })).toBe(true);
    expect(rosterTicketMode({ settings, connections: conn('connected') })).toBe(true);
    expect(rosterTicketMode({ settings, connections: conn('checking') })).toBe(true);
  });
  it('is on while any of several accounts is connected (jira-multi-account FR-43)', () => {
    const b = { ...conn('connected')[0], id: 'b' };
    expect(rosterTicketMode({ settings, connections: [...conn('signed-out'), b] })).toBe(true);
    expect(rosterTicketMode({ settings, connections: [...conn('signed-out'), { ...b, state: 'error' }] })).toBe(false);
  });
});

describe('pickUpCountLabel', () => {
  it('is absent until the picker was opened, then the last count', () => {
    expect(pickUpCountLabel(undefined)).toBeNull();
    expect(pickUpCountLabel(6)).toBe('6 for you');
    expect(pickUpCountLabel(0)).toBe('0 for you');
  });
});

describe('ticketSecondLine', () => {
  const s = { name: 'oauth-state-retry' };
  it('a live row is `<session> · <activity>`, or the name alone', () => {
    expect(ticketSecondLine({ session: s, settled: false, activity: 'Editing a.ts' })).toBe('oauth-state-retry · Editing a.ts');
    expect(ticketSecondLine({ session: s, settled: false, activity: null })).toBe('oauth-state-retry');
  });
  it('a settled row with every criterion ticked is ready to hand back', () => {
    const w = work({ criteria: [{ text: 'a', checked: true }, { text: 'b', checked: true }] });
    expect(ticketSecondLine({ session: s, settled: true, activity: null, work: w })).toBe('oauth-state-retry · 2 / 2 criteria · ready to hand back');
    // not while it runs
    expect(ticketSecondLine({ session: s, settled: false, activity: 'x', work: w })).toBe('oauth-state-retry · x');
  });
  it('some criteria unticked ⇒ the usual line', () => {
    const w = work({ criteria: [{ text: 'a', checked: true }, { text: 'b', checked: false }] });
    expect(ticketSecondLine({ session: s, settled: true, activity: 'idle', work: w })).toBe('oauth-state-retry · idle');
  });
  it('hand back done wins first', () => {
    const w = work({
      criteria: [{ text: 'a', checked: true }],
      pr: { url: 'u', number: 128, state: 'open' },
      lastWrites: [{ kind: 'handBackTransition', outcome: 'done', at: 1 }],
    });
    expect(ticketSecondLine({ session: s, settled: true, activity: null, work: w, handBackStatus: 'In Review' })).toBe(
      'Handed back · In Review · PR #128',
    );
  });
  it('a failed hand-back transition is not handed back', () => {
    const w = work({ lastWrites: [{ kind: 'handBackTransition', outcome: 'failed', at: 1 }] });
    expect(ticketSecondLine({ session: s, settled: true, activity: null, work: w })).toBe('oauth-state-retry');
  });
});

describe('small helpers', () => {
  it('noTicketLine', () => {
    expect(noTicketLine(null)).toBe('No ticket');
    expect(noTicketLine('failed')).toBe('No ticket · failed');
  });
  it('criteriaCount', () => {
    expect(criteriaCount(undefined)).toBeNull();
    expect(criteriaCount(work())).toBeNull();
    expect(criteriaCount(work({ criteria: [{ text: 'a', checked: true }, { text: 'b', checked: false }] }))).toEqual({ checked: 1, total: 2 });
  });
  it('ticketActiveMs is null until JI-8 accumulates time', () => {
    expect(ticketActiveMs(undefined)).toBeNull();
    expect(ticketActiveMs(work())).toBeNull();
    expect(ticketActiveMs(work({ activeMs: 3_900_000 }))).toBe(3_900_000);
  });
});

describe('formatActiveMs', () => {
  it('reads minutes under an hour, `h mm` above', () => {
    expect(formatActiveMs(0)).toBe('0 min');
    expect(formatActiveMs(12 * 60_000 + 20_000)).toBe('12 min');
    expect(formatActiveMs(65 * 60_000)).toBe('1 h 05');
    expect(formatActiveMs(59 * 60_000 + 40_000)).toBe('1 h 00');
  });
});
