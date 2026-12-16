// cohorte-tickets-panel (FRAN-80, CL-5) — the ticket summary the Tickets list shows on its right:
// id + tags, title, Take / Abandon… / Open, the CP0 decision card of a `validate` ticket (with its confirm
// strip), Need, acceptance criteria and Requester / Epic / Depends on /
// Updated. An epic has its Run box and its tickets instead of a Take.

import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { Tag } from '../../ui/Tag';
import AbandonControl from './AbandonControl';
import { openFeature, startConfirm } from './actions';
import ConfirmStrip from './ConfirmStrip';
import { epicChildren, runOfEpic } from './runs';
import { EpicRun } from './TicketRunBox';
import { clock } from './feature-detail';
import type { TicketRow } from './tickets';
import { actErrorMessage } from './waiting-card';
import './tickets-panel.css';

export default function TicketSummary({ root, row, onTake, onSelect }: { root: string; row: TicketRow; onTake: (t: CohorteTicket) => void; onSelect: (ticket: string) => void }): JSX.Element {
  const { ticket, feature } = row;
  const busy = useCohorteStore((s) => s.busy[`${root}\u0000${ticket.id}`] === true);
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const epic = ticket.type === 'epic';
  const ran = useCohorteStore((s) => epic && runOfEpic(s.roots[root]?.runs ?? [], ticket.id) !== null);
  const children = epic ? epicChildren(tickets ?? [], ticket.id) : [];
  const titleOf = (id: string) => tickets?.find((t) => t.id === id)?.title ?? id;
  // cohorte-abandon: the strip is mounted here, not in AbandonControl, so Cohorte's result stays
  // readable after the poll that moved the feature. Only the kinds this panel starts: CP0 has its own
  // in Cp0Card, and a waiting card elsewhere mounts the strip of its own confirmations.
  const stripOpen = useCohorteStore((s) => {
    const c = s.confirms[root];
    return c?.ticket === ticket.id && (c.decision.kind === 'abandon' || c.decision.kind === 'take-over');
  });
  return (
    <article className="ticket-summary" aria-label={`Ticket ${ticket.id}`}>
      <div className="ticket-summary__head">
        <code className="ticket-summary__id">
          {ticket.id}
          {ticket.key && ticket.key !== ticket.id && ` · ${ticket.key}`}
        </code>
        <span className="ticket-summary__tags">
          <Tag>{ticket.type}</Tag>
          {!epic && <Tag>{ticket.priority}</Tag>}
          {!epic && <Tag>size {ticket.size}</Tag>}
        </span>
      </div>
      <h3 className="ticket-summary__title">{ticket.title}</h3>
      {(row.canTake || feature) && (
        <div className="ticket-summary__actions">
          {row.canTake && (
            <Button size="sm" variant="secondary" busy={busy} disabled={busy} onClick={() => onTake(ticket)}>
              Take
            </Button>
          )}
          {feature && <AbandonControl root={root} state={feature} cardShown={false} ownsStrip={false} compact />}
          {feature && (
            <Button size="sm" variant="secondary" shortcut="⏎" onClick={() => openFeature(root, ticket.id)}>
              Open
            </Button>
          )}
        </div>
      )}
      {row.partOf && !feature && <p className="ticket-run__line">Part of the run {row.partOf}: Cohorte starts it when its turn comes.</p>}
      {stripOpen && <ConfirmStrip root={root} />}
      <Cp0Card root={root} ticket={ticket.id} validate={ticket.status === 'validate'} />
      {ticket.need.trim() && (
        <section className="ticket-summary__section">
          <h4 className="ticket-summary__label">Need</h4>
          <p className="ticket-summary__need">{ticket.need}</p>
        </section>
      )}
      {ticket.criteria.length > 0 && (
        <section className="ticket-summary__section">
          <h4 className="ticket-summary__label">Acceptance criteria · {ticket.criteria.length}</h4>
          <ol className="ticket-summary__criteria">
            {ticket.criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ol>
        </section>
      )}
      {epic && <EpicRun root={root} epic={ticket.id} />}
      {/* a run lists the same tickets, with where each one stands */}
      {!ran && children.length > 0 && (
        <section className="ticket-summary__section">
          <h4 className="ticket-summary__label">Tickets · {children.length}</h4>
          <ul className="ticket-children">
            {children.map((t) => (
              <li key={t.id}>
                <button type="button" className="ticket-run__row" onClick={() => onSelect(t.id)}>
                  <span className="ticket-run__text">
                    <span className="truncate">{t.title}</span>
                    <span className="ticket-run__what truncate">{[t.status, t.dependsOn.length > 0 && `after ${t.dependsOn.map(titleOf).join(', ')}`].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl className="ticket-summary__facts">
        <dt>Requester</dt>
        <dd>{ticket.requester || '—'}</dd>
        {ticket.parent && (
          <>
            <dt>Epic</dt>
            <dd>{titleOf(ticket.parent)}</dd>
          </>
        )}
        {ticket.dependsOn.length > 0 && (
          <>
            <dt>Depends on</dt>
            <dd>{ticket.dependsOn.map(titleOf).join(', ')}</dd>
          </>
        )}
        <dt>Updated</dt>
        <dd title={ticket.updated}>{clock(ticket.updated, Date.now()) || ticket.updated}</dd>
      </dl>
    </article>
  );
}

/**
 * CP0: a `validate` ticket has no feature yet, so its decision lives here. Both moves are
 * person-only and confirmed by typing `yes` in the strip this card opens — never by a button.
 */
function Cp0Card({ root, ticket, validate }: { root: string; ticket: string; validate: boolean }): JSX.Element | null {
  // Only a CP0 confirmation for this ticket mounts the strip here, so one PTY never gets two strips.
  // The card outlives the `validate` status while its strip is open, so Cohorte's result stays
  // readable after the poll that moved the ticket.
  const stripOpen = useCohorteStore((s) => {
    const c = s.confirms[root];
    return c?.ticket === ticket && c.decision.kind === 'cp0';
  });
  const [error, setError] = useState<string | null>(null);
  if (!validate && !stripOpen) return null;
  const cp0 = (to: 'backlog' | 'rejected') => {
    setError(null);
    void startConfirm(root, { kind: 'cp0', ticket, to }).then((err) => setError(err ? actErrorMessage(err) : null));
  };
  return (
    <div className="ticket-cp0" role="group" aria-label="Validate this ticket">
      <div className="ticket-cp0__head">
        <ShieldCheck size={14} aria-hidden />
        <span>Validate this ticket</span>
      </div>
      <p className="ticket-cp0__body">Nothing is built until it moves to the backlog. Read the need and the criteria below first.</p>
      <div className="ticket-cp0__actions">
        <Button size="sm" variant="attention" disabled={stripOpen} onClick={() => cp0('backlog')}>
          Move to backlog…
        </Button>
        <Button size="sm" variant="ghost" disabled={stripOpen} onClick={() => cp0('rejected')}>
          Reject…
        </Button>
        <span className="ticket-cp0__hint">confirm by typing yes</span>
      </div>
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {stripOpen && <ConfirmStrip root={root} />}
    </div>
  );
}
