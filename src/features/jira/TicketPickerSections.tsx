// New task › From a ticket — the list itself (Figma 77 `466:56237`, 77a–77d): one section per mapped
// Jira project, each with its own head, its tickets, or its own trouble and the way out of it. With a
// single project there is no head. What it shows is decided in ticket-picker-sections.ts.

import type { JiraTicketSummary } from '../../../contract/jira-tickets';
import { useDelayedFlag } from '../../lib/hooks/useDelayedFlag';
import { severalAccounts } from '../../lib/jira-connections';
import { useJiraStore } from '../../lib/jiraStore';
import { refUid } from '../../lib/ticket-uid';
import { Button } from '../../ui/Button';
import type { JiraSettingsTarget } from './settings-request';
import { truncatedLine } from './ticket-picker';
import { sectionCount, sectionNotice, type SectionDef, type ShownSection } from './ticket-picker-sections';
import { TicketRow, type TicketRowProps } from './TicketRow';
import './ticket-picker.css';

const SKELETON_MS = 300;

export interface TicketPickerSectionsProps {
  sections: readonly ShownSection[];
  /** One project in scope: a head would say nothing. */
  single: boolean;
  /** The row at place `i` of the whole list. */
  row: (t: JiraTicketSummary, i: number) => Omit<TicketRowProps, 'ticket'>;
  onRetry: (def: SectionDef) => void;
  onSettings: (target: JiraSettingsTarget) => void;
}

export function TicketPickerSections({ sections, single, row, onRetry, onSettings }: TicketPickerSectionsProps): JSX.Element {
  const connections = useJiraStore((s) => s.connections);
  const names = useJiraStore((s) => s.jiraProjects);
  const several = severalAccounts(connections);
  const skeleton = useDelayedFlag(
    sections.some((s) => s.data.phase === 'loading'),
    SKELETON_MS,
  );
  return (
    <>
      {sections.map(({ def, data, tickets, start }) => {
        const name = names[def.connectionId]?.find((p) => p.key === def.jiraProjectKey)?.name;
        const notice = sectionNotice(
          def,
          data,
          connections?.find((c) => c.id === def.connectionId),
          several,
        );
        const query: JiraSettingsTarget = { kind: 'query', connectionId: def.connectionId, jiraProjectKey: def.jiraProjectKey };
        const editQuery = (
          <Button size="sm" onClick={() => onSettings(query)}>
            Edit in Settings
          </Button>
        );
        const label = [name ?? def.jiraProjectKey, several && def.account, data.phase === 'ok' && `${sectionCount(data)} ${data.tickets.length === 1 ? 'ticket' : 'tickets'}`].filter(Boolean).join(', ');
        return (
          <div key={def.id} className={single ? undefined : 'ticket-picker-section'} role="group" aria-label={label} aria-busy={data.phase === 'loading' || undefined}>
            {!single && (
              <div className="ticket-picker-section__head" aria-hidden="true">
                <span className="ticket-picker-section__key">{def.jiraProjectKey}</span>
                {name && <span>{name}</span>}
                {several && <span className="ticket-picker-section__account">{def.account}</span>}
                <span className="ticket-picker-section__count">{sectionCount(data)}</span>
              </div>
            )}
            {data.phase === 'loading' &&
              skeleton &&
              (single ? [0, 1, 2, 3] : [0]).map((i) => (
                <div key={i} className="ticket-row ticket-row--skeleton" aria-hidden="true">
                  <span className="ticket-task__bar ticket-task__bar--short" />
                  <span className="ticket-task__bar" />
                  <span className="ticket-task__bar ticket-task__bar--mid" />
                </div>
              ))}
            {tickets.map((t, i) => (
              <TicketRow key={refUid(t)} ticket={t} {...row(t, start + i)} />
            ))}
            {notice && (
              <div className={notice.bad ? 'ticket-picker-section__notice ticket-picker-section__notice--bad' : 'ticket-picker-section__notice'}>
                <p>{notice.text}</p>
                {notice.action === 'edit' && editQuery}
                {notice.action === 'retry' && (
                  <Button size="sm" onClick={() => onRetry(def)}>
                    Retry
                  </Button>
                )}
                {notice.action === 'reconnect' && (
                  <Button size="sm" onClick={() => onSettings({ kind: 'reconnect', connectionId: def.connectionId })}>
                    Reconnect
                  </Button>
                )}
              </div>
            )}
            {data.phase === 'ok' && data.truncated && (
              <div className="ticket-picker-section__notice">
                <p>{truncatedLine(data.tickets.length, data.total)}</p>
                {editQuery}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
