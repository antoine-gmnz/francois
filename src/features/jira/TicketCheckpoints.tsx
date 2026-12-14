// jira-cohorte-bridge FR-19 (JI-11) — Figma 68 `348:34478` (light L68 `349:35410`): the Ticket
// tab's head, CHECKPOINTS and CRITERIA · FROZEN SPEC for a cohorte-linked ticket. Every word and
// state is decided in ticket-checkpoints.ts; this is DOM assembly. Read-only: nothing here writes
// Jira or runs cohorte.

import type { ReactNode } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { useJiraStore } from '../../lib/jiraStore';
import { refUid } from '../../lib/ticket-uid';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { SidePanelLabel } from '../../ui/SidePanel';
import { StateIcon } from '../../ui/StateIcon';
import { TicketKey } from './TicketKey';
import { checkpointsView } from './ticket-checkpoints';
import { useTicketTable, type LinkedCohorte } from './useThroughCohorte';
import './ticket-tab.css';

export interface TicketCheckpointsProps {
  ticket: NonNullable<SessionMeta['ticket']>;
  linked: LinkedCohorte;
  summary: string;
  jiraCriteria: readonly string[];
  onRefresh: () => void;
  /** jira-multi-account FR-48: whose ticket it is, and what is wrong with Jira for it. */
  account: ReactNode;
  problem: ReactNode;
}

export default function TicketCheckpoints({ ticket, linked, summary, jiraCriteria, onRefresh, account, problem }: TicketCheckpointsProps): JSX.Element {
  const settings = useJiraStore((s) => s.cohorte);
  const cp4 = useJiraStore((s) => s.cp4[refUid(ticket)]);
  const table = useTicketTable(ticket);
  const v = checkpointsView({ key: ticket.key, cohorte: linked, settings, table, cp4, jiraCriteria });
  return (
    <>
      <div className="ticket-tab__head">
        <div className="ticket-tab__meta">
          <TicketKey value={v.header.key} />
          <span className="ticket-cp__cohorte truncate" title={`cohorte ticket ${v.header.cohorteId}`}>
            <Icon name="cohorte" size={12} />
            <span className="truncate">{v.header.cohorteId}</span>
          </span>
          <span className="app-flex-spacer" />
          <IconButton size={24} title="Refresh from Jira" onClick={onRefresh}>
            <Icon name="refresh" size={12} />
          </IconButton>
          <a className="ticket-tab__open" href={ticket.url} target="_blank" rel="noreferrer" title="Open in Jira">
            <Icon name="external" size={12} />
          </a>
        </div>
        {account}
        <div className="ticket-tab__summary">{summary}</div>
        {v.others && <div className="ticket-tab__note">{v.others}</div>}
        {problem}
      </div>

      <div className="ticket-cp">
        <div className="ticket-cp__head">
          <span className="ticket-cp__label">CHECKPOINTS</span>
          <span className="app-flex-spacer" />
          <span className="ticket-cp__col">Jira status</span>
        </div>
        {v.rows.map((r) => (
          <div
            key={r.id}
            className={`ticket-cp__row ticket-cp__row--${r.glyph}${r.held ? ' ticket-cp__row--held' : ''}${r.glyph === 'running' ? ' ticket-cp__row--live' : ''}`}
          >
            <StateIcon kind={r.glyph} size={16} />
            <div className="ticket-cp__text">
              <span className="ticket-cp__title">{r.title}</span>
              <span className="ticket-cp__sub">{r.sub}</span>
            </div>
            <span className={r.mirrored && r.id !== 'autopilot' ? 'ticket-cp__status' : 'ticket-cp__status ticket-cp__status--faint'}>{r.jira}</span>
          </div>
        ))}
        {v.otherMove && <div className="ticket-cp__other">{v.otherMove}</div>}
      </div>

      <p className="ticket-cp__mirror">{v.mirror}</p>

      <SidePanelLabel count={String(v.criteria.length)}>{v.criteriaFrom === 'plan' ? 'Criteria · frozen spec' : 'Criteria · cohorte ticket'}</SidePanelLabel>
      {v.criteria.length === 0 ? (
        <div className="ticket-tab__empty">No criteria yet — the lead writes them at CP1.</div>
      ) : (
        <ul className="ticket-cp__criteria">
          {v.criteria.map((c, i) => (
            <li key={`${i}:${c.text}`} className="ticket-cp__crit">
              <span className="ticket-cp__crit-text truncate" title={c.text}>
                {c.text}
              </span>
              <span className="ticket-cp__origin">{c.origin}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="ticket-cp__foot">
        {v.criteriaFrom === 'plan' ? 'Checked by review, proven at CP3 in the Definition of Done.' : 'The frozen spec has no criteria yet; these are the cohorte ticket’s.'}
      </p>
    </>
  );
}
