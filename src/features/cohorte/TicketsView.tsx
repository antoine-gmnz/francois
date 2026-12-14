// cohorte-native-v4 FR-33 — the Tickets list (main-pane tab `cohorte:<root>`).
// cohorte-tickets-panel (FRAN-80, CL-5) — two-line rows, a "Waiting on you" group first, and a
// 400px summary panel on the right that shows the selected ticket (and carries CP0).

import { Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isTypingTarget } from '../../app/shortcut-guard';
import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { Tag } from '../../ui/Tag';
import { closeCohorteTab, openFeature, runRelay } from './actions';
import { refreshCohorte } from './cohorteFeed';
import { groupTickets, moveSelection, resolveSelection, visibleTicketIds, type TicketGroupKey, type TicketRow } from './tickets';
import NewTicketForm from './NewTicketForm';
import { openRuns } from './runs';
import { RunLine } from './TicketRunBox';
import TicketSummary from './TicketSummary';
import './cohorte.css';
import './tickets-panel.css';

/** A key typed into a field (or Enter on a focused button/link) belongs to it, not to the list. */
function ownsKey(target: EventTarget | null, key: string): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (isTypingTarget(el)) return true;
  return key === 'Enter' && el !== null && (el.tagName === 'BUTTON' || el.tagName === 'A');
}

export default function TicketsView({ root }: { root: string }): JSX.Element {
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const features = useCohorteStore((s) => s.roots[root]?.features);
  const runs = useCohorteStore((s) => s.roots[root]?.runs);
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);
  const pollError = useCohorteStore((s) => s.roots[root]?.pollError ?? null);
  const groups = useMemo(() => groupTickets(tickets ?? [], features ?? {}, runs ?? []), [tickets, features, runs]);
  const [collapsed, setCollapsed] = useState<Partial<Record<TicketGroupKey, boolean>>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  const ids = useMemo(() => visibleTicketIds(groups, collapsed), [groups, collapsed]);
  const selectedId = resolveSelection(ids, chosen);
  const selected = useMemo(() => groups.flatMap((g) => g.rows).find((r) => r.ticket.id === selectedId) ?? null, [groups, selectedId]);

  // `n` = New ticket. Capture phase, so the app-wide `n` (new session) never also fires.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (ownsKey(e.target, e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      setCreating(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The view takes focus when it opens, so ↑/↓/Enter reach it — and only it: they are handled on
  // the view's own element, never window-wide, so the roster, another pane or a modal keep theirs.
  useEffect(() => {
    if (!viewRef.current?.contains(document.activeElement)) viewRef.current?.focus({ preventScroll: true });
  }, [root]);

  // ↑/↓ = selection, Enter = open the selected ticket's feature (nothing without one).
  const onViewKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || ownsKey(e.target, e.key)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setChosen(moveSelection(ids, selectedId, e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter' && !e.repeat && selected?.feature) {
      e.preventDefault();
      openFeature(root, selected.ticket.id);
    }
  };

  useEffect(() => {
    if (!selectedId) return;
    listRef.current?.querySelector(`[data-ticket="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  /** Select a ticket named elsewhere on the screen, opening its group when it is folded. */
  const reveal = (id: string) => {
    const g = groups.find((x) => x.rows.some((r) => r.ticket.id === id));
    if (g) setCollapsed((c) => ({ ...c, [g.key]: false }));
    setChosen(id);
  };

  const take = (t: CohorteTicket) => void runRelay(root, t.id, { verb: 'take', ticket: t.id }).then(setError);

  return (
    <div ref={viewRef} className="cohorte-view tickets-view" tabIndex={-1} onKeyDown={onViewKey}>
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
          {openRuns(runs ?? []).map((r) => (
            <RunLine key={r.key} root={root} run={r} onEpic={reveal} />
          ))}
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
                {!isCollapsed && g.rows.map((r) => <Row key={r.ticket.id} row={r} selected={r.ticket.id === selectedId} onSelect={() => {
                  setChosen(r.ticket.id);
                  viewRef.current?.focus({ preventScroll: true });
                }} />)}
              </section>
            );
          })}
        </div>
        <aside className="tickets-split__panel scz" aria-label="Ticket summary">
          {selected ? <TicketSummary key={selected.ticket.id} root={root} row={selected} onTake={take} onSelect={reveal} /> : <EmptyPane>Select a ticket to read it here.</EmptyPane>}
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
      className={`cohorte-ticket-row${selected ? ' cohorte-ticket-row--selected' : ''}`}
      role="option"
      aria-selected={selected}
      data-ticket={ticket.id}
      onClick={onSelect}
    >
      <span className={`cohorte-ticket-row__dot${row.waiting ? '' : ' cohorte-ticket-row__dot--off'}`} aria-hidden />
      <span className="cohorte-ticket-row__text">
        <span className="cohorte-ticket-row__title truncate">{ticket.title}</span>
        <span className="cohorte-ticket-row__sub truncate">
          <code className="cohorte-ticket-row__id">{ticket.id}</code>
          <span className={`cohorte-ticket-row__line cohorte-ticket-row__line--${row.tone}`}> · {row.line}</span>
        </span>
      </span>
      <span className="cohorte-ticket-row__tags">
        <Tag>{ticket.type}</Tag>
        {ticket.priority === 'high' && <Tag>high</Tag>}
      </span>
    </div>
  );
}
