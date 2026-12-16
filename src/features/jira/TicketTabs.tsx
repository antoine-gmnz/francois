// jira-epic-cohorte FR-34, brief §72 — `Tickets n | Epics n` above New task's list. Nothing at all
// when no mapped project has cohorte: the modal is then exactly what it was.

import { Tab, TabGroup } from '../../ui/Tab';
import './epic-picker.css';

export interface TicketTabsProps {
  shown: boolean;
  tab: 'tickets' | 'epics';
  /** null while not counted yet (72a: no count). */
  tickets: number | null;
  epics: number | null;
  /** A start in flight owns the body. */
  disabled: boolean;
  onTab: (tab: 'tickets' | 'epics') => void;
}

export function TicketTabs({ shown, tab, tickets, epics, disabled, onTab }: TicketTabsProps): JSX.Element | null {
  if (!shown) return null;
  return (
    <TabGroup className="ticket-task__tabs" label="Tickets or epics">
      <Tab size="sm" selected={tab === 'tickets'} count={tickets ?? undefined} disabled={disabled} onSelect={() => onTab('tickets')}>
        Tickets
      </Tab>
      <Tab size="sm" selected={tab === 'epics'} count={epics ?? undefined} disabled={disabled} onSelect={() => onTab('epics')}>
        Epics
      </Tab>
    </TabGroup>
  );
}
