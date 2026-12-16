// cohorte-native-v4 FR-37 — the Cohorte actions menu. Each item starts a session
// whose first message is its `/cohorte-*` command; `Alt` sends it into the
// focused idle session of the project instead. Frame/Loop pick a ticket first.

import { useState } from 'react';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { Modal } from '../../ui/Modal';
import { MENU_ITEMS, pickableTickets, selectMenuRuns, selectMenuTickets, type CohorteMenuItem } from './actions-menu';
import { runItem } from './menu-run';
import './cohorte.css';

export default function CohorteActionsMenu(): JSX.Element | null {
  const menu = useCohorteStore((s) => s.menu);
  const tickets = useCohorteStore(selectMenuTickets);
  const runs = useCohorteStore(selectMenuRuns);
  // Alt from the first click carries through the ticket pick (either click may hold it).
  const [picking, setPicking] = useState<{ item: CohorteMenuItem; alt: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!menu) return null;

  const close = () => {
    setPicking(null);
    useCohorteStore.getState().closeMenu();
  };
  const go = (item: CohorteMenuItem, alt: boolean, ticket?: string) => {
    if (busy) return;
    setBusy(true);
    void runItem(item, menu.cwd, { ticket, alt, projectId: menu.projectId, accountId: menu.accountId }).then((ok) => {
      setBusy(false);
      if (ok) close();
    });
  };
  const choose = (item: CohorteMenuItem, alt: boolean) => (item.needsTicket ? setPicking({ item, alt }) : go(item, alt));

  const choices = picking ? pickableTickets(picking.item, tickets, runs) : [];
  return (
    <Modal onClose={close} width={380} closeOnBackdropClick closeOnEscape ariaLabel="Cohorte actions">
      <div className="cohorte-menu">
        <h2 className="cohorte-menu__title">{picking ? picking.item.label : 'Cohorte'}</h2>
        {!picking &&
          MENU_ITEMS.map((item) => (
            <button key={item.id} type="button" className="cohorte-menu__item" disabled={busy} onClick={(e) => choose(item, e.altKey)}>
              <span className="cohorte-menu__label">{item.label}</span>
              <span className="cohorte-menu__hint">{item.hint}</span>
            </button>
          ))}
        {picking && choices.length === 0 && <p className="cohorte-settings__quiet">No ticket to pick right now.</p>}
        {picking &&
          choices.map((t) => (
            <button key={t.id} type="button" className="cohorte-menu__item" disabled={busy} onClick={(e) => go(picking.item, picking.alt || e.altKey, t.id)}>
              <code>{t.id}</code>
              <span className="cohorte-menu__label truncate">{t.title}</span>
            </button>
          ))}
        <div className="cohorte-card__actions">
          {picking && (
            <Button size="sm" variant="ghost" onClick={() => setPicking(null)}>
              Back
            </Button>
          )}
          <span className="cohorte-menu__tip">Hold Alt to use the focused idle session.</span>
        </div>
      </div>
    </Modal>
  );
}
