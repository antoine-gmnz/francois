// cohorte-native-v4 FR-33 — the Tickets list (main-pane tab `cohorte:<root>`).
// cohorte-tickets-panel (FRAN-80, CL-5) — two-line rows, a "Waiting on you" group first, and a
// 400px summary panel on the right that shows the selected ticket (and carries CP0).

import { Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { Tag } from '../../ui/Tag';
import { closeCohorteTab, openFeature, runRelay } from './actions';
import { refreshCohorte } from './cohorteFeed';
import { groupTickets, moveSelection, resolveSelection, visibleTicketIds, type TicketGroupKey, type TicketRow } from './tickets';
import NewTicketForm from './NewTicketForm';
import TicketSummary from './TicketSummary';
import './cohorte.css';
import './tickets-panel.css';

/** A key typed into a field (or on a focused button, for Enter) belongs to it, not to the list. */
function ownsKey(target: EventTarget | null, key: string): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true;
  return key === 'Enter' && (el.tagName === 'BUTTON' || el.tagName === 'A');
}

export default function TicketsView({ root }: { root: string }): JSX.Element {
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const features = useCohorteStore((s) => s.roots[root]?.features);
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);
  const pollError = useCohorteStore((s) => s.roots[root]?.pollError ?? null);
  const groups = useMemo(() => groupTickets(tickets ?? [], features ?? {}), [tickets, features]);
  const [collapsed, setCollapsed] = useState<Partial<Record<TicketGroupKey, boolean>>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const ids = useMemo(() => visibleTicketIds(groups, collapsed), [groups, collapsed]);
  const selectedId = resolveSelection(ids, chosen);
  const selected = useMemo(() => groups.flatMap((g) => g.rows).find((r) => r.ticket.id === selectedId) ?? null, [groups, selectedId]);

  // The keys read the latest list through a ref, so the listener is installed once.
  const keyState = useRef({ ids, selectedId, selected });
  keyState.current = { ids, selectedId, selected };

  // `n` = New ticket, ↑/↓ = selection, Enter = open the selected ticket's feature. Capture phase,
  // so the app-wide `n` (new session) never also fires.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (ownsKey(e.target, e.key)) return;
      const { ids: list, selectedId: cur, selected: row } = keyState.current;
      if (e.key === 'n') {
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();
        setCreating(true);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setChosen(moveSelection(list, cur, e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter') {
        if (e.repeat || !row?.feature) return;
        e.preventDefault();
        e.stopPropagation();
        openFeature(root, row.ticket.id);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [root]);

  useEffect(() => {
    if (!selectedId) return;
    listRef.current?.querySelector(`[data-ticket="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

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
        <Button size="sm" variant="primary" shortcut="N" onClick={() => setCreating(true)}>
          <Plus size={12} aria-hidden /> New ticket
        </Button>
        <Button size="sm" variant="ghost" title="Back to the session" aria-label="Close tickets" onClick={closeCohorteTab}>
          <X size={12} aria-hidden />
        </Button>
      </header>
      {pollError && <p className="cohorte-view__warn">Cohorte did not answer ({pollError.message}). Retrying.</p>}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {creating && <NewTicketForm root={root} onDone={() => setCreating(false)} />}
      <div className="tickets-split">
        <div ref={listRef} className="cohorte-view__body tickets-split__list scz" role="listbox" aria-label="Tickets">
          {groups.length === 0 && <EmptyPane>{loaded ? 'No tickets yet — press n to create one.' : 'Loading tickets…'}</EmptyPane>}
          {groups.map((g) => {
            const isCollapsed = collapsed[g.key] ?? g.collapsed;
            return (
              <section key={g.key} className={`cohorte-group${g.key === 'waiting' ? ' cohorte-group--waiting' : ''}`}>
                <button type="button" className="cohorte-group__head" aria-expanded={!isCollapsed} onClick={() => setCollapsed({ ...collapsed, [g.key]: !isCollapsed })}>
                  <span aria-hidden>{isCollapsed ? '▸' : '▾'}</span>
                  <span className="cohorte-group__label">{g.label}</span>
                  <span className="cohorte-group__count">{g.rows.length}</span>
                </button>
                {!isCollapsed && g.rows.map((r) => <Row key={r.ticket.id} row={r} selected={r.ticket.id === selectedId} onSelect={() => setChosen(r.ticket.id)} />)}
              </section>
            );
          })}
        </div>
        <aside className="tickets-split__panel scz" aria-label="Ticket summary">
          {selected ? <TicketSummary root={root} row={selected} onTake={take} /> : <EmptyPane>Select a ticket to read it here.</EmptyPane>}
        </aside>
      </div>
    </div>
  );
}

/** Two levels: the title, then `id · what is happening` — violet when it waits on you, cyan when it runs. */
function Row({ row, selected, onSelect }: { row: TicketRow; selected: boolean; onSelect: () => void }): JSX.Element {
  const { ticket } = row;
  return (
    <div
      className={`ticket-row${selected ? ' ticket-row--selected' : ''}`}
      role="option"
      aria-selected={selected}
      data-ticket={ticket.id}
      onClick={onSelect}
    >
      <span className={`ticket-row__dot${row.waiting ? '' : ' ticket-row__dot--off'}`} aria-hidden />
      <span className="ticket-row__text">
        <span className="ticket-row__title truncate">{ticket.title}</span>
        <span className="ticket-row__sub truncate">
          <code className="ticket-row__id">{ticket.id}</code>
          <span className={`ticket-row__line ticket-row__line--${row.tone}`}> · {row.line}</span>
        </span>
      </span>
      <span className="ticket-row__tags">
        <Tag>{ticket.type}</Tag>
        {ticket.priority === 'high' && <Tag>high</Tag>}
      </span>
    </div>
  );
}
