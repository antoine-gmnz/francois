import { describe, expect, it, vi } from 'vitest';
import type { JiraConnection, JiraSettings, JiraTicketDetail } from '../../../contract/jira-tickets';
import {
  allSettled,
  composeComment,
  commentProblem,
  defaultTicks,
  mergeTicks,
  formatDuration,
  handBackInput,
  handBackPlan,
  outcomesOf,
  parseDuration,
  prForBranch,
  runPrLine,
  summaryLine,
  waitSettled,
  worklogProblem,
  type Ticks,
} from './hand-back';
import type { TicketAccount } from './ticket-account';

function settings(over: Partial<JiraSettings['writes']> = {}, rest: Partial<JiraSettings> = {}): JiraSettings {
  return {
    enabled: true,
    mappings: [{ jiraProjectKey: 'ORB', projectId: 'p1' }],
    jql: 'assignee = currentUser()',
    branchTemplate: '{type}/{key}-{slug}',
    sessionNameTemplate: '{slug}',
    writes: {
      startTransition: true,
      handBackTransition: true,
      handBackComment: true,
      worklog: true,
      ...over,
    },
    connections: [],
    ...rest,
  };
}

function detail(reason?: 'notInWorkflow' | 'already', available = true): Pick<JiraTicketDetail, 'transitions'> {
  const handBack = { from: 'In Progress', to: 'In Review', available, ...(reason ? { reason } : {}) };
  return { transitions: { start: { from: 'To Do', to: 'In Progress', available: true }, handBack } };
}

const ids = { site: 'acme.atlassian.net', ticketId: '10042', sessionId: 's1' };
const values = { comment: 'Fixed in the PR linked above.', worklog: '1h 05m' };
const allOn: Ticks = { pr: true, transition: true, comment: true, worklog: true };

describe('handBackPlan', () => {
  it('draws the four lines; worklog is off by default, the others on', () => {
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), null);
    expect(defaultTicks(plan)).toEqual({ pr: true, transition: true, comment: true, worklog: false });
    expect(plan.transition).toMatchObject({ from: 'In Progress', to: 'In Review', disabled: false });
  });

  it('hides a write whose Settings switch is off, or a transition with no status', () => {
    const plan = handBackPlan(settings({ handBackComment: false, worklog: false }), null, 'ORB-412', detail(), null);
    expect(plan.comment.shown).toBe(false);
    expect(plan.worklog.shown).toBe(false);
    expect(plan.transition.shown).toBe(false);
    expect(plan.pr.shown).toBe(true);
  });

  it('hides every Jira line when Jira is turned off', () => {
    const plan = handBackPlan(settings({}, { enabled: false }), 'In Review', 'ORB-412', detail(), null);
    expect([plan.transition.shown, plan.comment.shown, plan.worklog.shown]).toEqual([false, false, false]);
  });

  it('disables a status the workflow lacks before the click, never substitutes it', () => {
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail('notInWorkflow'), null);
    expect(plan.transition).toMatchObject({ disabled: true, note: 'ORB has no "In Review" — skipped' });
    expect(defaultTicks(plan).transition).toBe(false);
  });

  it('keeps the reason-less preview (unavailable, no reason) runnable', () => {
    expect(handBackPlan(settings(), 'In Review', 'ORB-412', detail(undefined, false), null).transition.disabled).toBe(false);
  });

  it('defaults an already-there transition off', () => {
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail('already'), null);
    expect(plan.transition).toMatchObject({ disabled: false, defaultOn: false, note: 'Already In Review' });
  });

  it('disables every write for an unmapped project or a deleted ticket', () => {
    for (const plan of [
      handBackPlan(settings({}, { mappings: [] }), 'In Review', 'ORB-412', detail(), null),
      handBackPlan(settings(), 'In Review', 'ORB-412', null, null, 'JIRA_TICKET_NOT_FOUND'),
      // The key is mapped, but for another site than this ticket's.
      handBackPlan(settings(), 'In Review', 'ORB-412', null, null, 'JIRA_PROJECT_NOT_MAPPED'),
    ]) {
      expect([plan.transition.disabled, plan.comment.disabled, plan.worklog.disabled]).toEqual([true, true, true]);
    }
    expect(handBackPlan(settings({}, { mappings: [] }), 'In Review', 'ORB-412', detail(), null).comment.note).toBe(
      'ORB is no longer mapped — Settings › Jira',
    );
    // Unreachable is not a reason to disable: the lines fail and stay retryable.
    expect(handBackPlan(settings(), 'In Review', 'ORB-412', null, null, 'JIRA_UNREACHABLE').comment.disabled).toBe(false);
  });

  it('disables every write for a ticket moved to an unmapped project (§7 moved)', () => {
    const moved = { ...detail(), movedTo: 'SEC-9' };
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', moved, null);
    expect([plan.transition.disabled, plan.comment.disabled, plan.worklog.disabled]).toEqual([true, true, true]);
    expect(plan.comment.note).toBe('SEC is no longer mapped — Settings › Jira');
    // Moved within mapped projects: still writable.
    const mapped = settings({}, { mappings: [{ jiraProjectKey: 'ORB', projectId: 'p1' }, { jiraProjectKey: 'SEC', projectId: 'p1' }] });
    expect(handBackPlan(mapped, 'In Review', 'ORB-412', moved, null).comment.disabled).toBe(false);
  });

  describe('with the ticket’s account (jira-multi-account FR-48)', () => {
    const connection = { id: 'b', site: 'client-b.atlassian.net' } as JiraConnection;
    const account = (problem: TicketAccount['problem'], covered = true): TicketAccount => ({
      connection: covered ? connection : null,
      name: 'Client B',
      site: connection.site,
      postedAs: null,
      problem,
    });
    const jiraLines = (a: TicketAccount, error: string | null = null) => {
      const p = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), null, error, a);
      return [p.transition, p.comment, p.worklog];
    };

    it('turns the Jira lines off before the click, with the reason — never the pull request', () => {
      for (const kind of ['refused', 'disconnected', 'none'] as const) {
        const a = account({ kind, text: `${kind}: why`, action: null }, kind !== 'none');
        for (const l of jiraLines(a)) expect(l).toMatchObject({ shown: true, disabled: true, defaultOn: false, note: `${kind}: why` });
        const plan = handBackPlan(settings(), 'In Review', 'ORB-412', null, null, 'JIRA_NOT_CONNECTED', a);
        expect(plan.pr).toMatchObject({ disabled: false, defaultOn: true });
        expect(handBackInput(ids, plan, allOn, values, null)).toBeNull();
      }
    });

    it('lets a write try an unreachable site, and one whose account is well', () => {
      const down = account({ kind: 'unreachable', text: 'x', action: null });
      expect(jiraLines(down, 'JIRA_UNREACHABLE').map((l) => l.disabled)).toEqual([false, false, false]);
      expect(jiraLines(account(null)).map((l) => l.disabled)).toEqual([false, false, false]);
      // The core's word stands when it found no mapping.
      expect(jiraLines(account(null), 'JIRA_PROJECT_NOT_MAPPED').every((l) => l.disabled)).toBe(true);
    });
  });

  it('skips the PR line when a PR already exists', () => {
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), { number: 128, url: 'u', state: 'open' });
    expect(plan.pr).toMatchObject({ disabled: true, note: 'PR #128 already open' });
  });
});

describe('handBackInput', () => {
  const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), null);

  it('carries every ticked Jira line', () => {
    expect(handBackInput(ids, plan, allOn, values, null)).toEqual({
      ...ids,
      transition: true,
      comment: { body: values.comment },
      worklog: { seconds: 3900 },
    });
  });

  it('never sends an unticked line (the key is absent)', () => {
    const input = handBackInput(ids, plan, { ...allOn, transition: false, worklog: false }, values, null)!;
    expect(Object.keys(input).sort()).toEqual(['comment', 'sessionId', 'site', 'ticketId']);
  });

  it('never sends a disabled or hidden line even if ticked', () => {
    const blocked = handBackPlan(settings({ worklog: false }), 'In Review', 'ORB-412', detail('notInWorkflow'), null);
    expect(handBackInput(ids, blocked, allOn, values, null)).toEqual({ ...ids, comment: { body: values.comment } });
  });

  it('is null when no Jira line runs', () => {
    expect(handBackInput(ids, plan, { pr: true, transition: false, comment: false, worklog: false }, values, null)).toBeNull();
  });

  it('Retry sends the one line', () => {
    expect(handBackInput(ids, plan, allOn, values, null, 'worklog')).toEqual({ ...ids, worklog: { seconds: 3900 } });
  });

  it('sends the comment exactly as composed with the PR link', () => {
    const input = handBackInput(ids, plan, allOn, values, 'https://gh/pr/7')!;
    expect(input.comment!.body).toBe(composeComment(values.comment, 'https://gh/pr/7'));
    expect(input.comment!.body).toBe('Fixed in the PR linked above.\n\nPull request: https://gh/pr/7');
  });
});

describe('composeComment', () => {
  it('appends the link once, never twice', () => {
    expect(composeComment('Done.', null)).toBe('Done.');
    expect(composeComment('See https://gh/pr/7', 'https://gh/pr/7')).toBe('See https://gh/pr/7');
    expect(composeComment('Done.\n\n', 'https://gh/pr/7')).toBe('Done.\n\nPull request: https://gh/pr/7');
  });

  it('refuses empty and over-16-KiB bodies', () => {
    expect(commentProblem('  ')).not.toBeNull();
    expect(commentProblem('é'.repeat(8193))).not.toBeNull();
    expect(commentProblem('ok')).toBeNull();
  });
});

describe('durations', () => {
  it('parses the editable worklog forms', () => {
    for (const [t, s] of [
      ['1h 05m', 3900],
      ['1h05', 3900],
      ['1 h 05', 3900],
      ['65m', 3900],
      ['65', 3900],
      ['1:05', 3900],
      ['2h', 7200],
      ['', null],
      ['soon', null],
    ] as const) {
      expect(parseDuration(t), t).toBe(s);
    }
    expect(formatDuration(3900)).toBe('1h 05m');
    expect(formatDuration(1500)).toBe('25m');
  });

  it('refuses under a minute', () => {
    expect(worklogProblem('0m')).toBe('At least one minute.');
    expect(worklogProblem('1m')).toBeNull();
  });
});

describe('summaryLine', () => {
  it('shows only the parts it has', () => {
    expect(summaryLine({ criteria: { met: 3, total: 3 }, sessions: 2, files: { count: 6, add: 97, del: 31 } })).toBe(
      '3 / 3 criteria met · 2 sessions · 6 files +97 −31',
    );
    expect(summaryLine({ sessions: 1 })).toBe('1 session');
  });
});

describe('outcomesOf', () => {
  const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), null);
  const input = handBackInput(ids, plan, allOn, values, null)!;
  const ctx = { to: 'In Review', key: 'ORB-412' };

  it('maps each result onto its line, a failure not stopping the rest', () => {
    const out = outcomesOf(
      input,
      {
        ok: true,
        data: {
          writes: [
            { kind: 'handBackTransition', outcome: 'skipped', reason: 'notInWorkflow', at: 1 },
            { kind: 'handBackComment', outcome: 'failed', error: { code: 'JIRA_UNREACHABLE', message: 'offline' }, at: 1 },
            { kind: 'worklog', outcome: 'done', at: 1 },
          ],
        },
      },
      ctx,
    );
    expect(out.transition).toEqual({ outcome: 'skipped', text: 'ORB has no "In Review" — skipped' });
    expect(out.comment).toEqual({ outcome: 'failed', text: 'offline' });
    expect(out.worklog).toEqual({ outcome: 'done', text: null });
  });

  it('fails every sent line when the call itself fails', () => {
    const out = outcomesOf(input, { ok: false, error: { code: 'INVALID_INPUT', message: 'bad' } }, ctx);
    expect([out.transition?.outcome, out.comment?.outcome, out.worklog?.outcome]).toEqual(['failed', 'failed', 'failed']);
  });

  it('says what did not change when Jira refused the account, and who covers the ticket', () => {
    const refused = { code: 'JIRA_NOT_CONNECTED' as const, message: 'Client B: Jira refused the saved token.' };
    const writes = [
      { kind: 'handBackTransition' as const, outcome: 'failed' as const, error: refused, at: 1 },
      { kind: 'handBackComment' as const, outcome: 'failed' as const, error: refused, at: 1 },
      { kind: 'worklog' as const, outcome: 'skipped' as const, reason: 'notMapped' as const, at: 1 },
    ];
    const none = 'No Jira account covers ORB on client-b.atlassian.net.';
    const said = (c: Parameters<typeof outcomesOf>[2]) => {
      const out = outcomesOf(input, { ok: true, data: { writes } }, c);
      return [out.transition?.text, out.comment?.text, out.worklog?.text];
    };
    expect(said({ ...ctx, from: 'In Progress', unmapped: none })).toEqual([`${refused.message} ORB-412 is still In Progress.`, refused.message, none]);
    // Without the status, or after a timeout (the move may have landed), nothing is claimed.
    expect(said(ctx)).toEqual([refused.message, refused.message, 'ORB is no longer mapped — Settings › Jira']);
    const offline = [{ kind: 'handBackTransition' as const, outcome: 'failed' as const, error: { code: 'JIRA_UNREACHABLE' as const, message: 'offline' }, at: 1 }];
    expect(outcomesOf(input, { ok: true, data: { writes: offline } }, { ...ctx, from: 'In Progress' }).transition?.text).toBe('offline');
  });

  it('settles only once every running line has an outcome', () => {
    const ticks = { ...allOn, pr: false };
    expect(allSettled(plan, ticks, {})).toBe(false);
    expect(allSettled(plan, ticks, outcomesOf(input, null, ctx))).toBe(true);
  });
});

describe('PR line', () => {
  it('finds the newest PR for the branch', () => {
    const pulls = [
      { number: 3, head: 'fix/a', url: 'u3', state: 'closed' as const },
      { number: 9, head: 'fix/a', url: 'u9', state: 'open' as const },
      { number: 12, head: 'fix/b', url: 'u12', state: 'open' as const },
    ];
    expect(prForBranch(pulls, 'fix/a')).toEqual({ number: 9, url: 'u9', state: 'open' });
    expect(prForBranch(pulls, 'nope')).toBeNull();
    expect(prForBranch(pulls, null)).toBeNull();
  });

  const names = { session: 'oauth-retry', branch: 'fix/a' };

  it('fails without sending when the session is busy', async () => {
    const send = vi.fn(async () => true);
    const r = await runPrLine({ busy: () => true, send, settled: async () => {}, lookup: async () => null }, names);
    expect(r.outcome).toEqual({ outcome: 'failed', text: 'oauth-retry is busy — Retry' });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends, waits for the turn, then looks the PR up', async () => {
    const order: string[] = [];
    const r = await runPrLine(
      {
        busy: () => false,
        send: async () => (order.push('send'), true),
        settled: async () => void order.push('settled'),
        lookup: async () => (order.push('lookup'), { number: 7, url: 'u7', state: 'open' }),
      },
      names,
    );
    expect(order).toEqual(['send', 'settled', 'lookup']);
    expect(r).toEqual({ outcome: { outcome: 'done', text: 'PR #7' }, pr: { number: 7, url: 'u7', state: 'open' } });
  });

  it('fails when no PR exists after the turn', async () => {
    const r = await runPrLine({ busy: () => false, send: async () => true, settled: async () => {}, lookup: async () => null }, names);
    expect(r.outcome.text).toBe('No pull request found for fix/a');
  });
});

describe('waitSettled', () => {
  it('resolves after busy → idle', async () => {
    vi.useFakeTimers();
    let busy = false;
    let fire = () => {};
    const p = waitSettled(() => busy, (fn) => ((fire = fn), () => {}));
    let resolved = false;
    void p.then(() => (resolved = true));
    busy = true;
    fire();
    await vi.advanceTimersByTimeAsync(5000);
    expect(resolved).toBe(false);
    busy = false;
    fire();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);
    vi.useRealTimers();
  });

  it('resolves after the grace period when the session never turns busy', async () => {
    vi.useFakeTimers();
    let resolved = false;
    void waitSettled(() => false, () => () => {}, 3000).then(() => (resolved = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
    vi.useRealTimers();
  });
});

describe('mergeTicks', () => {
  it('never re-ticks a line the user turned off when a read lands', () => {
    const before = handBackPlan(settings(), 'In Review', 'ORB-412', null, null);
    const user: Ticks = { ...defaultTicks(before), comment: false };
    const after = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), { number: 9, url: 'u', state: 'open' });
    const merged = mergeTicks(after, user, new Set(['comment']));
    expect(merged.comment).toBe(false);
    // Untouched lines follow the new plan: the PR now exists, so its line defaults off.
    expect(merged.pr).toBe(false);
    expect(mergeTicks(after, null, new Set())).toEqual(defaultTicks(after));
  });

  it('does not count a closed, unmerged PR as existing', () => {
    expect(handBackPlan(settings(), 'In Review', 'ORB-412', detail(), { number: 4, url: 'u', state: 'closed' }).pr.disabled).toBe(false);
  });

  it('marks only an accepted comment as posted', () => {
    const plan = handBackPlan(settings(), 'In Review', 'ORB-412', detail(), null);
    const input = handBackInput(ids, plan, allOn, values, null)!;
    const out = outcomesOf(input, { ok: true, data: { writes: [{ kind: 'handBackComment', outcome: 'done', at: 1 }] } }, { to: 'In Review', key: 'ORB-412' });
    expect(out.comment).toEqual({ outcome: 'done', text: null, posted: values.comment });
  });
});
