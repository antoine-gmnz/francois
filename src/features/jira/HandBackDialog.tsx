// jira-tickets FR-34–FR-38 (JI-8, FRAN-35) — the Hand back modal, Figma 65 `342:32800` / L65
// `343:33464`. The summary line, then one card per write in the fixed order PR → transition →
// comment → worklog, each with its own switch. Opening it reads (the ticket, the repo's PRs, the
// diff summary) and asks the session for a draft; nothing is written to Jira before the
// **Hand back <KEY>** click. Each line then shows done / skipped / failed, a failed line keeps a
// Retry that re-runs it alone, and **Done** closes once every line has settled.

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { isBusyStatus } from '../../../contract/fleet-board';
import type { JiraTicketDetail } from '../../../contract/jira-tickets';
import { diffGetSummary, githubListPulls, jiraGet, jiraHandBack, jiraRequestReport } from '../../lib/api';
import { optionsOf, optionsOfTicket } from '../../lib/jira-resolve';
import { useJiraStore } from '../../lib/jiraStore';
import { identityOf, refUid } from '../../lib/ticket-uid';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Modal } from '../../ui/Modal';
import { Switch } from '../../ui/Switch';
import { requestCreatePr } from '../diff/create-pr';
import {
  allSettled,
  commentProblem,
  mergeTicks,
  formatDuration,
  handBackInput,
  handBackPlan,
  type HandBackLineId,
  type HandBackPlan,
  type KnownPr,
  type LineOutcome,
  outcomesOf,
  parseDuration,
  prForBranch,
  runPrLine,
  summaryLine,
  type Ticks,
  waitSettled,
  willRun,
  worklogProblem,
} from './hand-back';
import { closeHandBack, useHandBackRequest } from './hand-back-request';
import { commentSub } from './ticket-account';
import { AccountProblemLine } from './TicketAccountLine';
import { useTicketAccount } from './useTicketAccount';
import { TicketKey } from './TicketKey';
import './hand-back.css';

/** Mounted once in App: renders the modal for the requested session, if it carries a ticket. */
export default function HandBackHost(): JSX.Element | null {
  const sessionId = useHandBackRequest((s) => s.sessionId);
  const session = useStore((s) => (sessionId ? s.sessions.find((m) => m.id === sessionId) : undefined));
  if (!session?.ticket) return null;
  return <HandBackDialog key={session.id} session={session} onClose={closeHandBack} />;
}

type Outcomes = Partial<Record<HandBackLineId, LineOutcome>>;
type DraftState = 'idle' | 'drafting' | 'busy' | 'ready' | 'none';

function HandBackDialog({ session, onClose }: { session: SessionMeta; onClose: () => void }): JSX.Element | null {
  const ticket = session.ticket!;
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const sessions = useStore((s) => s.sessions);
  const branch = session.worktree?.branch ?? null;

  const [detail, setDetail] = useState<JiraTicketDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [existingPr, setExistingPr] = useState<KnownPr | null>(null);
  const [foundPr, setFoundPr] = useState<KnownPr | null>(null);
  const [files, setFiles] = useState<{ count: number; add: number; del: number } | undefined>(undefined);
  const [comment, setComment] = useState('');
  const [worklog, setWorklog] = useState('');
  const [draft, setDraft] = useState<DraftState>('idle');
  const [outcomes, setOutcomes] = useState<Outcomes>({});
  /** The plan as it was at the click: an account that goes meanwhile never takes a Retry away. */
  const [started, setStarted] = useState<HandBackPlan | null>(null);
  const [readsLeft, setReadsLeft] = useState(2);
  const openedAt = useRef(Date.now());
  const dropDraft = useRef(false);
  const touched = useRef(new Set<HandBackLineId>());
  // A dismissed modal never goes on to write (the PR line can wait a long time on the session).
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  // jira-multi-account FR-48: whose writes these are — the account of where the ticket lives now.
  const account = useTicketAccount(ticket, detail?.movedTo);
  const usable = account.connection?.state === 'connected' ? account.connection.id : null;

  const readTicket = async (): Promise<void> => {
    // A ticket whose site is unknown is on no account: the core would refuse it too.
    if (!ticket.site) return setDetailError('JIRA_PROJECT_NOT_MAPPED');
    const r = await jiraGet({ site: ticket.site, key: ticket.key }).catch(() => null);
    if (closed.current) return;
    setDetailError(r?.ok ? null : (r?.error.code ?? 'JIRA_UNREACHABLE'));
    if (r?.ok) setDetail(r.data);
  };
  // Reconnected, or mapped again, with the dialog open: what could not be read can be now.
  useEffect(() => {
    if (usable && detailError && detailError !== 'JIRA_TICKET_NOT_FOUND') void readTicket();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per account that comes back
  }, [usable]);

  // Reads only — none of these writes to Jira.
  useEffect(() => {
    let live = true;
    void readTicket().finally(() => live && setReadsLeft((n) => n - 1));
    void githubListPulls({ cwd: session.cwd, state: 'all', limit: 50 })
      .then((r) => live && r.ok && setExistingPr(prForBranch(r.data, branch)))
      .catch(() => {})
      .finally(() => live && setReadsLeft((n) => n - 1));
    void diffGetSummary(session.id)
      .then((r) => {
        if (live && r.ok) setFiles({ count: r.data.files.length, add: r.data.totalAdd, del: r.data.totalDel });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // Once per opening: the session and ticket are fixed for this dialog (keyed by session id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // FR-37: ask the session for its draft — only when idle; a busy session is refused in place and
  // never auto-sent later.
  useEffect(() => {
    if (isBusyStatus(session.status)) {
      setDraft('busy');
      return;
    }
    setDraft('drafting');
    void jiraRequestReport({ sessionId: session.id, handBack: true })
      .then((r) => {
        if (!r.ok) setDraft(r.error.code === 'SESSION_BUSY' ? 'busy' : 'none');
      })
      .catch(() => setDraft('none'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const arrived = useJiraStore((s) => s.handBackDrafts[session.id]);
  useEffect(() => {
    if (!arrived || arrived.at < openedAt.current || dropDraft.current || draft !== 'drafting') return;
    if ('text' in arrived) {
      setComment(arrived.text);
      setDraft('ready');
    } else setDraft(arrived.failed === 'busy' ? 'busy' : 'none');
  }, [arrived, draft]);

  const current = useMemo(() => {
    if (!settings) return null;
    const options = account.connection ? optionsOf(settings, account.connection.id) : optionsOfTicket(settings, connections, ticket);
    return handBackPlan(settings, options.handBackStatus, ticket.key, detail, existingPr, detailError, account);
  }, [settings, connections, ticket, detail, existingPr, detailError, account]);
  const plan = started ?? current;
  const [ticks, setTicks] = useState<Ticks | null>(null);
  useEffect(() => {
    // A read landing re-derives the defaults, but never overrides a switch the user moved.
    if (plan && !started) setTicks((t) => mergeTicks(plan, t, touched.current));
  }, [plan, started]);

  const ticketSessions = sessions.filter((s) => s.ticket && refUid(s.ticket) === refUid(ticket)).length;
  const summary = summaryLine({ sessions: Math.max(ticketSessions, 1), files });
  const livePr = existingPr && existingPr.state !== 'closed' ? existingPr : null;
  const prUrl = foundPr?.url ?? livePr?.url ?? null;
  const liveStatus = sessions.find((s) => s.id === session.id)?.status;
  // Reconnect opens Settings: the dialog steps aside and comes back as it was, its comment included.
  const inSettings = useStore((s) => s.projectsOpen || s.accountsOpen);
  if (inSettings) return null;

  if (!plan || !ticks) {
    return (
      <Modal ariaLabel={`Hand back ${ticket.key}`} onClose={onClose} width={640} closeOnEscape>
        <div className="hand-back__loading">Reading Jira settings…</div>
      </Modal>
    );
  }

  const runs = (id: HandBackLineId) => willRun(plan, ticks, id);
  const problem =
    (runs('comment') && commentProblem(comment)) || (runs('worklog') && worklogProblem(worklog)) || null;
  const drafting = draft === 'drafting' && !dropDraft.current;
  const anything = (['pr', 'transition', 'comment', 'worklog'] as const).some(runs);
  const reading = readsLeft > 0;
  const settled = started !== null && allSettled(plan, ticks, outcomes);
  const running = started !== null && !settled;

  const ids = { ...identityOf(ticket), sessionId: session.id };
  const ctx = { to: plan.transition.to, from: plan.transition.from, key: ticket.key, unmapped: account.problem?.kind === 'none' ? account.problem.text : null };

  async function runPr(): Promise<KnownPr | null> {
    setOutcomes((o) => ({ ...o, pr: { outcome: 'running', text: null } }));
    const isBusy = () => isBusyStatus(useStore.getState().sessions.find((m) => m.id === session.id)?.status ?? 'idle');
    const r = await runPrLine(
      {
        busy: isBusy,
        send: () => requestCreatePr(session.id, { titlePrefix: `${ticket.key}: ` }),
        settled: () => waitSettled(isBusy, (fn) => useStore.subscribe(fn)),
        lookup: async () => {
          const res = await githubListPulls({ cwd: session.cwd, state: 'all', limit: 50 });
          return res.ok ? prForBranch(res.data, branch) : null;
        },
      },
      { session: session.name, branch: branch ?? 'this branch' },
    );
    setOutcomes((o) => ({ ...o, pr: r.outcome }));
    if (r.pr) setFoundPr(r.pr);
    return r.pr;
  }

  async function runJira(link: string | null, only?: Exclude<HandBackLineId, 'pr'>): Promise<void> {
    const input = handBackInput(ids, plan!, ticks!, { comment, worklog }, link, only);
    if (!input) return;
    const running: Outcomes = {};
    if (input.transition) running.transition = { outcome: 'running', text: null };
    if (input.comment) running.comment = { outcome: 'running', text: null };
    if (input.worklog) running.worklog = { outcome: 'running', text: null };
    setOutcomes((o) => ({ ...o, ...running }));
    if (closed.current) return;
    const res = await jiraHandBack(input).catch(() => null);
    setOutcomes((o) => ({ ...o, ...outcomesOf(input, res, ctx) }));
  }

  async function handBack(): Promise<void> {
    setStarted(plan);
    // FR-36: PR first; the Jira lines run even if it failed (the comment then carries no link).
    const pr = runs('pr') ? await runPr() : null;
    if (closed.current) return;
    await runJira(pr?.url ?? prUrl);
  }

  function retry(id: HandBackLineId): void {
    if (id === 'pr') void runPr();
    else void runJira(prUrl, id);
  }

  const setTick = (id: HandBackLineId, on: boolean) => {
    touched.current.add(id);
    setTicks({ ...ticks, [id]: on });
  };
  const prOutcome: LineOutcome | undefined =
    outcomes.pr?.outcome === 'running' && (liveStatus === 'awaiting_approval' || liveStatus === 'awaiting_input')
      ? { outcome: 'running', text: `${session.name} is waiting on you` }
      : outcomes.pr;

  return (
    <Modal ariaLabel={`Hand back ${ticket.key}`} onClose={onClose} width={640} closeOnEscape>
      <header className="hand-back__head">
        <span className="hand-back__title">Hand back</span>
        <TicketKey value={ticket.key} />
      </header>
      <div className="hand-back__body">
        <div className="hand-back__ticket">{ticket.summary}</div>
        <div className="hand-back__summary">{summary}</div>
        {account.postedAs && <div className="hand-back__posted-as">Posted as {account.postedAs}</div>}
        {account.problem && settings?.enabled && <AccountProblemLine problem={account.problem} onRetry={() => void readTicket()} />}

        <Line
          id="pr"
          plan={plan.pr}
          ticked={ticks.pr}
          locked={started !== null}
          outcome={prOutcome}
          title={`Open a pull request${branch ? '' : ' for this session'}`}
          sub={branch ? `${branch} · title starts with ${ticket.key}:` : 'Sent to the session as its Create PR turn'}
          onTick={(on) => setTick('pr', on)}
          onRetry={() => retry('pr')}
        />
        <Line
          id="transition"
          plan={plan.transition}
          ticked={ticks.transition}
          locked={started !== null}
          outcome={outcomes.transition}
          title={`Move ${ticket.key} to ${plan.transition.to}`}
          sub={plan.transition.from ? `${plan.transition.from} → ${plan.transition.to}` : `→ ${plan.transition.to}`}
          onTick={(on) => setTick('transition', on)}
          onRetry={() => retry('transition')}
        />
        <Line
          id="comment"
          plan={plan.comment}
          ticked={ticks.comment}
          locked={started !== null}
          outcome={outcomes.comment}
          title={`Comment on ${ticket.key}`}
          sub={commentSub(account)}
          onTick={(on) => setTick('comment', on)}
          onRetry={() => retry('comment')}
        >
          {outcomes.comment?.posted !== undefined ? (
            <pre className="hand-back__posted" aria-label="Posted comment">
              {outcomes.comment.posted}
            </pre>
          ) : (
            <div className="hand-back__comment">
              <textarea
                className="hand-back__textarea"
                value={comment}
                disabled={started !== null || !ticks.comment || plan.comment.disabled}
                placeholder={drafting ? 'Drafting…' : 'Write the comment.'}
                onChange={(e) => setComment(e.target.value)}
                aria-label={`Comment on ${ticket.key}`}
              />
              {prUrl && !comment.includes(prUrl) && <div className="hand-back__appended">+ Pull request: {prUrl}</div>}
              {!prUrl && runs('pr') && <div className="hand-back__appended">+ Pull request: &lt;url&gt; — appended once the PR exists</div>}
              <div className="hand-back__hint">
                {draft === 'ready' && 'Written by the session from its own transcript — edit freely.'}
                {drafting && (
                  <>
                    Drafting…{' '}
                    <button
                      type="button"
                      className="hand-back__link"
                      onClick={() => {
                        dropDraft.current = true;
                        setDraft('none');
                      }}
                    >
                      Write it yourself
                    </button>
                  </>
                )}
                {draft === 'busy' && `${session.name} is busy — wait or write the comment yourself`}
                {draft === 'none' && 'No draft from the session — write the comment yourself.'}
              </div>
            </div>
          )}
        </Line>
        <Line
          id="worklog"
          plan={plan.worklog}
          ticked={ticks.worklog}
          locked={started !== null}
          outcome={outcomes.worklog}
          title={`Log ${worklogLabel(worklog)} on ${ticket.key}`}
          sub="Off by default · e.g. 1h 05m"
          onTick={(on) => setTick('worklog', on)}
          onRetry={() => retry('worklog')}
        >
          {ticks.worklog && !plan.worklog.disabled && !outcomes.worklog && (
            <input
              className="hand-back__duration"
              value={worklog}
              disabled={started !== null}
              placeholder="1h 05m"
              onChange={(e) => setWorklog(e.target.value)}
              aria-label="Time to log"
            />
          )}
        </Line>
      </div>
      <footer className="hand-back__foot">
        <span className="hand-back__foot-note">
          {reading && !started ? 'Reading the ticket and its pull request…' : problem && !started ? problem : drafting && ticks.comment ? 'Drafting… · Write it yourself' : 'Each line is one write. Nothing posts until you click.'}
        </span>
        {settled ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              {running ? 'Close' : 'Cancel'}
            </Button>
            <Button
              variant="primary"
              busy={running}
              disabled={started !== null || reading || !anything || !!problem || (drafting && ticks.comment)}
              onClick={() => void handBack()}
            >
              Hand back {ticket.key}
            </Button>
          </>
        )}
      </footer>
    </Modal>
  );
}

/** `Log 1h 05m on ORB-412` once a duration reads, else `Log time on …`. */
function worklogLabel(text: string): string {
  const s = parseDuration(text);
  return s !== null && s >= 60 ? formatDuration(s) : 'time';
}

interface LineProps {
  id: HandBackLineId;
  plan: { shown: boolean; disabled: boolean; note: string | null };
  ticked: boolean;
  locked: boolean;
  outcome: LineOutcome | undefined;
  title: string;
  sub: string;
  onTick: (on: boolean) => void;
  onRetry: () => void;
  children?: ReactNode;
}

function Line({ id, plan, ticked, locked, outcome, title, sub, onTick, onRetry, children }: LineProps): JSX.Element | null {
  if (!plan.shown) return null;
  const off = plan.disabled || !ticked;
  return (
    <section className={off ? 'hand-back__line hand-back__line--off' : 'hand-back__line'} aria-label={title} data-line={id}>
      <div className="hand-back__line-head">
        <div className="hand-back__line-text">
          <div className="hand-back__line-title">{title}</div>
          <div className="hand-back__line-sub">{plan.note ?? sub}</div>
        </div>
        <Switch label={title} on={!plan.disabled && ticked} disabled={plan.disabled || locked} onChange={onTick} />
      </div>
      {children}
      {outcome && (
        <div className={`hand-back__outcome hand-back__outcome--${outcome.outcome}`}>
          <span>{OUTCOME_LABEL[outcome.outcome]}</span>
          {outcome.text && <span className="hand-back__outcome-text">{outcome.text}</span>}
          {outcome.outcome === 'failed' && (
            <button type="button" className="hand-back__link" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const OUTCOME_LABEL: Record<LineOutcome['outcome'], string> = {
  running: 'Running…',
  done: 'Done',
  skipped: 'Skipped',
  failed: 'Failed',
};
