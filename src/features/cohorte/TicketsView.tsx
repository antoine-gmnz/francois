// cohorte-native-v4 FR-33 — the Tickets list (main-pane tab `cohorte:<root>`).

import { Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { Tag } from '../../ui/Tag';
import { StateIcon } from '../../ui/StateIcon';
import { closeCohorteTab, openFeature, runRelay, startConfirm } from './actions';
import AbandonControl from './AbandonControl';
import ConfirmStrip from './ConfirmStrip';
import { actErrorMessage } from './waiting-card';
import { refreshCohorte } from './cohorteFeed';
import { groupTickets, type TicketRow } from './tickets';
import NewTicketForm from './NewTicketForm';
import './cohorte.css';

export default function TicketsView({ root }: { root: string }): JSX.Element {
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const features = useCohorteStore((s) => s.roots[root]?.features);
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);
  const pollError = useCohorteStore((s) => s.roots[root]?.pollError ?? null);
  const groups = useMemo(() => groupTickets(tickets ?? [], features ?? {}), [tickets, features]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // `n` = New ticket. Capture phase, so the app-wide `n` (new session) never also fires.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      e.preventDefault();
      e.stopPropagation();
      setCreating(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const take = (t: CohorteTicket) => void runRelay(root, t.id, { verb: 'take', ticket: t.id }).then(setError);

  return (
    <div className="cohorte-view">
      <header className="cohorte-view__head">
        <h2 className="cohorte-view__title">Tickets</h2>
        <code className="cohorte-view__root">{root}</code>
        <span className="cohorte-view__spacer" />
        <Button size="sm" variant="ghost" title="Refresh from Cohorte" onClick={() => void refreshCohorte()}>
          <RefreshCw size={12} aria-hidden /> Refresh
        </Button>
        <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
          <Plus size={12} aria-hidden /> New ticket
        </Button>
        <Button size="sm" variant="ghost" title="Back to the session" aria-label="Close tickets" onClick={closeCohorteTab}>
          <X size={12} aria-hidden />
        </Button>
      </header>
      {pollError && <p className="cohorte-view__warn">Cohorte did not answer ({pollError.message}). Retrying.</p>}
      {error && <p className="cohorte-card__error" role="alert">{error}</p>}
      {creating && <NewTicketForm root={root} onDone={() => setCreating(false)} />}
      <div className="cohorte-view__body scz">
        {groups.length === 0 && <EmptyPane>{loaded ? 'No tickets yet — press n to create one.' : 'Loading tickets…'}</EmptyPane>}
        {groups.map((g) => {
          const isCollapsed = collapsed[g.status] ?? g.collapsed;
          return (
            <section key={g.status} className="cohorte-group">
              <button type="button" className="cohorte-group__head" aria-expanded={!isCollapsed} onClick={() => setCollapsed({ ...collapsed, [g.status]: !isCollapsed })}>
                <span aria-hidden>{isCollapsed ? '▸' : '▾'}</span>
                <span className="cohorte-group__label">{g.label}</span>
                <span className="cohorte-group__count">{g.rows.length}</span>
              </button>
              {!isCollapsed && g.rows.map((r) => <Row key={r.ticket.id} row={r} root={root} onTake={take} />)}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Row({ row, root, onTake }: { row: TicketRow; root: string; onTake: (t: CohorteTicket) => void }): JSX.Element {
  const { ticket, feature } = row;
  const busy = useCohorteStore((s) => s.busy[`${root}\u0000${ticket.id}`] === true);
  const stripOpen = useCohorteStore((s) => s.confirms[root]?.ticket === ticket.id);
  const [error, setError] = useState<string | null>(null);
  // CP0: a `validate` ticket has no feature yet, so no card can carry the decision — it lives on the row.
  // Both moves are person-only and confirmed by typing yes in the strip below.
  const cp0 = (to: 'backlog' | 'rejected') => {
    setError(null);
    void startConfirm(root, { kind: 'cp0', ticket: ticket.id, to }).then((err) => setError(err ? actErrorMessage(err) : null));
  };
  return (
    <>
    <div className="cohorte-row">
      {row.waiting ? <span className="cohorte-row__dot" title="Waiting on you" aria-label="Waiting on you" /> : <span className="cohorte-row__dot cohorte-row__dot--off" aria-hidden />}
      <code className="cohorte-row__id">{ticket.id}</code>
      <span className="cohorte-row__title truncate">{ticket.title}</span>
      <Tag>{ticket.type}</Tag>
      <Tag>{ticket.priority}</Tag>
      {feature && (
        <Tag>
          {feature.feature.phase === 'autopilot' || feature.feature.phase === 'building' ? <StateIcon kind="running" size={10} /> : null} {feature.feature.phase}
        </Tag>
      )}
      <span className="cohorte-row__actions">
        {ticket.status === 'validate' && (
          <>
            <Button size="sm" variant="secondary" disabled={stripOpen} onClick={() => cp0('backlog')}>
              Backlog…
            </Button>
            <Button size="sm" variant="ghost" disabled={stripOpen} onClick={() => cp0('rejected')}>
              Reject…
            </Button>
          </>
        )}
        {row.canTake && (
          <Button size="sm" variant="secondary" busy={busy} disabled={busy} onClick={() => onTake(ticket)}>
            Take
          </Button>
        )}
        {feature && <AbandonControl root={root} state={feature} cardShown={false} ownsStrip={false} compact />}
        {feature && (
          <Button size="sm" variant="ghost" onClick={() => openFeature(root, ticket.id)}>
            Open
          </Button>
        )}
      </span>
    </div>
    {error && <p className="cohorte-card__error" role="alert">{error}</p>}
    {stripOpen && <ConfirmStrip root={root} />}
    </>
  );
}
