// The session panel's **Ticket** tab — Figma 64 (`338:32256`, light L64 `343:33251`),
// jira-tickets FR-26–FR-29b (JI-7, FRAN-34). Every word and state is decided in ticket-tab.ts.
//
// On open (and on its refresh control) the tab reads the work record (`jira_work` — local: checks,
// sessions) and then the ticket (`jira_get` — Jira: status, comments; the core re-aligns the
// checks to Jira's current criteria and emits `work.update`). Jira unreachable: what is local
// (criteria + checks, links) stays, and the Jira parts say they were not refreshed.
//
// Only a click ticks (FR-26): the checkbox and a proposal's **Tick** both call
// `jira_setCriterion`; a session's proposal (FR-27) renders under its criterion and never ticks.
// **Hand back <KEY>…** goes through the one seam to JI-8's modal (hand-back-request.ts).

import { useCallback, useEffect, useState } from 'react';
import type { AppError, SessionMeta } from '../../../contract/common';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { JiraTicketDetail, TicketWork } from '../../../contract/jira-tickets';
import type { SessionPanelSectionProps } from '../../app/session-panel/sections';
import { jiraGet, jiraRequestReport, jiraSetCriterion, jiraWork } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { jiraEnabled, useJiraStore } from '../../lib/jiraStore';
import { identityOf, refUid } from '../../lib/ticket-uid';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { SidePanelBody, SidePanelFooter, SidePanelLabel } from '../../ui/SidePanel';
import { useSessionPull } from '../github/useSessionPull';
import { requestHandBack } from './hand-back-request';
import { accountOfError, footLine } from './ticket-account';
import { AccountLine, AccountProblemLine } from './TicketAccountLine';
import { useTicketAccount } from './useTicketAccount';
import { TicketKey } from './TicketKey';
import { requestTicketTask } from './ticket-task-request';
import { openFeature } from '../cohorte/actions';
import TicketCheckpoints from './TicketCheckpoints';
import { useCohorteDrives, useCohorteLink } from './useThroughCohorte';
import {
  criteriaCounter,
  criterionView,
  handBackSuggested,
  isSuperseded,
  linkedBranches,
  linkedSessions,
  metaLine,
  noCriteriaLine,
  proposalLine,
  pullRequestLine,
  reportNotice,
  UNKNOWN_SITE_LINE,
} from './ticket-tab';
import './ticket-tab.css';

type Read = { state: 'loading' } | { state: 'ok'; detail: JiraTicketDetail } | { state: 'error'; error: AppError };

export default function TicketSection({ session }: SessionPanelSectionProps): JSX.Element | null {
  const ticket = session.ticket;
  const mounted = useMounted();
  const work = useJiraStore((s) => (ticket ? s.work[refUid(ticket)] : undefined));
  const report = useJiraStore((s) => s.reports[session.id]);
  const sessions = useStore((s) => s.sessions);
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [pending, setPending] = useState<number | null>(null);
  // FR-28: the PR on this session's branch (the Changes card's own lookup) until FR-38 fills `pr`.
  const { pull } = useSessionPull(session.id, session.cwd);
  // jira-cohorte-bridge FR-10: cohorte drives this ticket — its writes are off, Hand back becomes
  // Open in the cohorte view.
  const drives = useCohorteDrives(session);
  // jira-cohorte-bridge FR-19 (JI-11): a linked ticket reads as cohorte's checkpoints — also once
  // cohorte is done with it, so an accepted ticket does not fall back to hand-checked criteria.
  const link = useCohorteLink(session);
  // FR-11b: turned off, the hand-back write surface goes.
  const writesOn = useJiraStore(jiraEnabled);

  // Keyed on the strings, not the TicketRef: SessionMeta (and so `ticket`) is a new object on
  // every `session.meta`, which must not re-read Jira.
  const ticketId = ticket?.id;
  const ticketKey = ticket?.key;
  const site = ticket?.site;
  const refresh = useCallback(async () => {
    if (!ticketId || !ticketKey) return;
    setRead((r) => (r.state === 'ok' ? r : { state: 'loading' }));
    const w = await jiraWork({ site, ticketId });
    if (!mounted.current) return;
    if (w.ok) useJiraStore.getState().setWork(w.data);
    if (!site) return setRead({ state: 'error', error: { code: 'JIRA_PROJECT_NOT_MAPPED', message: UNKNOWN_SITE_LINE } });
    const d = await jiraGet({ site, key: ticketKey });
    if (!mounted.current) return;
    if (d.ok) setRead({ state: 'ok', detail: d.data });
    else if (!isSuperseded(d.error)) setRead({ state: 'error', error: d.error });
  }, [site, ticketId, ticketKey, mounted]);

  // FR-29: fetched when the tab opens (this body mounts per tab + session) and on refresh.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // jira-multi-account FR-48: the ticket's account — and, once it is back, the read it had refused.
  const account = useTicketAccount(ticket, read.state === 'ok' ? read.detail.movedTo : undefined);
  const usable = account.connection?.state === 'connected' ? account.connection.id : null;
  useEffect(() => {
    if (usable && read.state === 'error') void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per account that comes back
  }, [usable]);

  if (!ticket) return null;
  const detail = read.state === 'ok' ? read.detail : null;
  const linked = linkedSessions(sessions, ticket, session.id);
  const suggested = handBackSuggested(work);
  const problem = accountOfError(account, read.state === 'error' ? read.error : null, ticket.key);
  const accountLine = <AccountLine account={account} />;
  const problemLine = problem && <AccountProblemLine problem={problem} onRetry={() => void refresh()} />;

  const setCriterion = async (index: number, checked: boolean) => {
    setPending(index);
    const r = await jiraSetCriterion({ ...identityOf(ticket), index, checked });
    if (!mounted.current) return;
    setPending(null);
    if (r.ok) useJiraStore.getState().setWork(r.data);
    else showToast(r.error.message, 'error');
  };

  const askForEvidence = async () => {
    const store = useJiraStore.getState();
    store.markReportPending(session.id);
    const r = await jiraRequestReport({ sessionId: session.id, handBack: false });
    if (r.ok) return;
    if (r.error.code === 'SESSION_BUSY') {
      store.applyEvent({ type: 'report.failed', sessionId: session.id, ...identityOf(ticket), reason: 'busy' });
    } else {
      useJiraStore.setState((s) => {
        const reports = { ...s.reports };
        delete reports[session.id];
        return { reports };
      });
      showToast(r.error.message, 'error');
    }
  };

  const handBack = () => {
    requestHandBack({ ...identityOf(ticket), key: ticket.key, sessionId: session.id });
  };

  const notice = reportNotice(report, session.name);
  const busy = session.status === 'running' || session.status === 'starting';

  return (
    <>
      <SidePanelBody className="ticket-tab">
        {link ? (
          <TicketCheckpoints
            ticket={ticket}
            linked={link.linked}
            summary={detail?.summary ?? ticket.summary}
            jiraCriteria={work?.criteria.length ? work.criteria.map((c) => c.text) : (detail?.criteria ?? [])}
            onRefresh={() => void refresh()}
            account={accountLine}
            problem={problemLine}
          />
        ) : (
          <>
            <div className="ticket-tab__head">
              <div className="ticket-tab__meta">
                <TicketKey value={ticket.key} />
                <span className="ticket-tab__type truncate">{metaLine(ticket.type, detail?.status.name ?? null)}</span>
                <span className="app-flex-spacer" />
                <IconButton size={24} title="Refresh from Jira" onClick={() => void refresh()}>
                  <Icon name="refresh" size={12} />
                </IconButton>
                <a className="ticket-tab__open" href={ticket.url} target="_blank" rel="noreferrer" title="Open in Jira">
                  <Icon name="external" size={12} />
                </a>
              </div>
              {accountLine}
              {detail?.movedTo && <div className="ticket-tab__note">Moved to {detail.movedTo}</div>}
              <div className="ticket-tab__summary">{detail?.summary ?? ticket.summary}</div>
              {problemLine}
            </div>

            <SidePanelLabel count={criteriaCounter(work)}>Acceptance criteria</SidePanelLabel>
            <Criteria
              work={work}
              detail={detail}
              loading={read.state === 'loading'}
              sessions={sessions}
              pending={pending}
              onSet={(i, c) => void setCriterion(i, c)}
            />
            {(work?.criteria.length ?? 0) > 0 && (
              <div className="ticket-tab__hint">
                <span>Proposed by the sessions from what they changed and ran — tick what you agree with.</span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void askForEvidence()}>
                  Ask for evidence
                </Button>
              </div>
            )}
            {notice && <div className="ticket-tab__notice">{notice}</div>}
          </>
        )}

        <SidePanelLabel>Linked</SidePanelLabel>
        <div className="ticket-tab__links">
          {linkedBranches(linked).map((b) => (
            <div key={b} className="ticket-tab__link">
              <Icon name="branch" size={12} />
              <span className="ticket-tab__mono truncate">{b}</span>
            </div>
          ))}
          <div className="ticket-tab__link">
            <Icon name="arrow-up" size={12} />
            <span className="truncate">Pull request</span>
            <span className="ticket-tab__link-state">{pullRequestLine(work, pull)}</span>
          </div>
          {linked.map((l) => (
            <div key={l.id} className="ticket-tab__link">
              <Icon name="agent" size={12} />
              <span className="truncate">{l.name}</span>
              <span className="ticket-tab__link-state">{l.label}</span>
            </div>
          ))}
          <button type="button" className="ticket-tab__link ticket-tab__link--action" onClick={() => requestTicketTask(ticket)}>
            <Icon name="plus" size={12} />
            <span className="truncate">Add a session to {ticket.key}</span>
          </button>
        </div>

        <Comments read={read} />
      </SidePanelBody>
      {drives === 'reading' ? (
        <SidePanelFooter>
          <span className="ticket-tab__foot">Reading cohorte's tickets for this project…</span>
        </SidePanelFooter>
      ) : link?.linked.active ? (
        <SidePanelFooter>
          <Button onClick={() => openFeature(link.root, link.linked.ticket.id)}>Open in the cohorte view</Button>
          {link.linked.state?.controls && <span className="ticket-tab__foot">Pause and Cancel live there.</span>}
        </SidePanelFooter>
      ) : drives ? (
        <SidePanelFooter>
          <Button onClick={() => openFeature(drives.root, drives.linked.ticket.id)}>Open in the cohorte view</Button>
          <span className="ticket-tab__foot">cohorte drives {ticket.key}: Francois's own Start and Hand back writes are off for it.</span>
        </SidePanelFooter>
      ) : writesOn && (
        <SidePanelFooter>
          <Button variant={suggested ? 'primary' : 'secondary'} onClick={handBack}>
            Hand back {ticket.key}…
          </Button>
          <span className="ticket-tab__foot">{footLine(account)}</span>
        </SidePanelFooter>
      )}
    </>
  );
}

function Criteria({
  work,
  detail,
  loading,
  sessions,
  pending,
  onSet,
}: {
  work: TicketWork | undefined;
  detail: JiraTicketDetail | null;
  loading: boolean;
  sessions: readonly SessionMeta[];
  pending: number | null;
  onSet: (index: number, checked: boolean) => void;
}) {
  const criteria = work?.criteria ?? [];
  if (criteria.length === 0) {
    if (loading) return <div className="ticket-tab__empty">Reading the ticket…</div>;
    return <div className="ticket-tab__empty">{noCriteriaLine(detail?.criteriaSource)}</div>;
  }
  return (
    <ul className="ticket-tab__criteria">
      {criteria.map((c, i) => {
        const view = criterionView(c);
        const line = proposalLine(c, sessions);
        return (
          <li key={`${i}:${c.text}`} className={`ticket-crit ticket-crit--${view}`}>
            <label className="ticket-crit__row">
              <input
                type="checkbox"
                className="ticket-crit__box"
                checked={c.checked}
                disabled={pending === i}
                onChange={(e) => onSet(i, e.target.checked)}
              />
              <span className="ticket-crit__text">{c.text}</span>
            </label>
            {line && (
              <div className="ticket-crit__proposal">
                <span className="ticket-crit__evidence">
                  proposed by <span className="ticket-crit__by">{line.by}</span> · {line.text}
                </span>
                {view === 'proposed' && (
                  <Button size="sm" variant="ghost" disabled={pending === i} onClick={() => onSet(i, true)}>
                    Tick
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** FR-29: FROM JIRA · N COMMENTS, read-only, newest last; never stored. */
function Comments({ read }: { read: Read }) {
  const now = Date.now();
  if (read.state !== 'ok') {
    return (
      <>
        <SidePanelLabel count="read-only">From Jira</SidePanelLabel>
        <div className="ticket-tab__empty">{read.state === 'loading' ? 'Reading the comments…' : 'Comments not refreshed.'}</div>
      </>
    );
  }
  const comments = read.detail.comments;
  return (
    <>
      <SidePanelLabel count="read-only">{`From Jira · ${comments.length} comment${comments.length === 1 ? '' : 's'}`}</SidePanelLabel>
      {comments.length === 0 ? (
        <div className="ticket-tab__empty">No comments.</div>
      ) : (
        <div className="ticket-tab__comments">
          {comments.map((c) => (
            <div key={c.id} className="ticket-comment">
              <div className="ticket-comment__head">
                {c.author} · {formatRelativeTime(c.createdAt, now)}
              </div>
              <div className="ticket-comment__body">{c.body}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The folded tab's compact figure: `n/m` criteria ticked, nothing when none are known. */
export function TicketBadge({ session }: { session: SessionMeta }): JSX.Element | null {
  const uid = session.ticket ? refUid(session.ticket) : undefined;
  const work = useJiraStore((s) => (uid ? s.work[uid] : undefined));
  if (!work || work.criteria.length === 0) return null;
  return <>{criteriaCounter(work).replace(/ /g, '')}</>;
}
