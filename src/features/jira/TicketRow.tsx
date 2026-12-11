// Figma "Jira / Ticket row" (338:32109): line 1 = Ticket key + type + status (mono, right);
// line 2 = summary (ellipsed); line 3 = `Sprint 42 · 3 pts · orbit`, or — when a live session
// already works the ticket — that session's status line in its state colour (the only colour a
// row may carry). States: hover, selected (--bg-selected), keyboard cursor (focus ring).

import type { JiraTicketSummary } from '../../../contract/jira-tickets';
import { TicketKey } from './TicketKey';
import type { WorkedLine } from './ticket-picker';
import './ticket-picker.css';

export interface TicketRowProps {
  ticket: JiraTicketSummary;
  meta: string;
  worked: WorkedLine | null;
  selected: boolean;
  cursor: boolean;
  id: string;
  onSelect: () => void;
}

export function TicketRow({ ticket, meta, worked, selected, cursor, id, onSelect }: TicketRowProps): JSX.Element {
  const cls = ['ticket-row'];
  if (selected) cls.push('ticket-row--selected');
  if (cursor) cls.push('ticket-row--cursor');
  return (
    <div id={id} role="option" aria-selected={selected} className={cls.join(' ')} onClick={onSelect} onMouseDown={(e) => e.preventDefault()}>
      <div className="ticket-row__head">
        <TicketKey value={ticket.key} />
        <span className="ticket-row__type">{ticket.type}</span>
        <span className="ticket-row__status">{ticket.status.name}</span>
      </div>
      <div className="ticket-row__summary truncate" title={ticket.summary}>
        {ticket.summary}
      </div>
      {meta && <div className="ticket-row__meta truncate">{meta}</div>}
      {worked && <div className={`ticket-row__worked ticket-row__worked--${worked.kind} truncate`}>{worked.text}</div>}
    </div>
  );
}
