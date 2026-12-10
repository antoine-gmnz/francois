// The right-hand session panel — redesign "Graphite & Signal", Figma "Session
// panel" (130:378). A 300px rail beside the main column: a 44px tab strip, then
// the selected section's own body + footer (sections.ts is the registry and says
// how to add one). Shown / hidden with `]`, the session header's panel toggle, or
// the strip's `×`; both the open flag and the tab persist (sessionPanelStore).
//
// The selected tab reads icon + label + count; the others fold to icon + their
// compact figure, exactly as drawn.

import { useEffect } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { openHandBack } from '../../features/jira/hand-back-request';
import { takeTicketDefault } from '../../features/jira/ticket-tab';
import { useCohorteStore } from '../../lib/cohorteStore';
import { jiraEnabled, useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { SidePanelEmpty } from '../../ui/SidePanel';
import { panelContext } from './panel-context';
import { resolveSection, SESSION_PANEL_SECTIONS, type SessionPanelSection } from './sections';
import './session-panel.css';

/** FR-29b: ticket sessions whose panel already opened once in this app run. */
const TICKET_DEFAULTED = new Set<string>();

export default function SessionPanel({ session }: { session: SessionMeta | null }) {
  const tab = useStore((s) => s.sessionPanelTab);
  const setTab = useStore((s) => s.setSessionPanelTab);
  const setShow = useStore((s) => s.setShowSessionPanel);
  const cohorteDetections = useCohorteStore((s) => s.detections);
  const sections = SESSION_PANEL_SECTIONS.filter((s) => !s.available || s.available(session, { cohorteDetections }));
  const current = resolveSection(sections, tab);
  // jira-tickets FR-29b: the Ticket tab is the default the first time a ticket session's panel
  // opens (this component renders only while the panel is open).
  const sessionId = session?.id ?? null;
  const hasTicket = session?.ticket !== undefined;
  useEffect(() => {
    if (takeTicketDefault(TICKET_DEFAULTED, sessionId, hasTicket)) {
      setTab('ticket');
    }
  }, [sessionId, hasTicket, setTab]);
  const jiraOn = useJiraStore(jiraEnabled);

  return (
    <aside className="session-panel" aria-label="session panel">
      <div className="session-panel__tabs" role="tablist">
        {sections.map((section) => (
          <PanelTab
            key={section.id}
            section={section}
            session={session}
            selected={current?.id === section.id}
            onSelect={() => setTab(section.id)}
          />
        ))}
        <span className="session-panel__spacer" />
        <IconButton size={28} title="Hide the session panel · ]" onClick={() => setShow(false)}>
          <Icon name="x" size={12} />
        </IconButton>
      </div>
      {/* jira-tickets JI-8: the interim way into Hand back until the Ticket tab (JI-7) carries
          its own **Hand back <KEY>…** footer — both call requestHandBack(). Opening writes nothing. */}
      {session?.ticket && jiraOn && (
        <div className="session-panel__ticket-bar">
          <span className="session-panel__ticket-key">{session.ticket.key}</span>
          <button type="button" className="session-panel__ticket-action" onClick={() => openHandBack(session.id)}>
            Hand back {session.ticket.key}…
          </button>
        </div>
      )}
      {session && current ? (
        <current.Body key={`${current.id}:${session.id}`} session={session} context={panelContext(session)} />
      ) : (
        <SidePanelEmpty>Select a session to see its changes and activity.</SidePanelEmpty>
      )}
    </aside>
  );
}

function PanelTab({
  section,
  session,
  selected,
  onSelect,
}: {
  section: SessionPanelSection;
  session: SessionMeta | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const Badge = section.Badge;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      title={section.label}
      className={selected ? 'session-panel__tab session-panel__tab--on' : 'session-panel__tab'}
      onClick={onSelect}
    >
      <Icon name={section.icon} size={14} />
      {selected && <span className="session-panel__tab-label">{section.label}</span>}
      {Badge && session && (
        <span className="session-panel__tab-count">
          <Badge session={session} />
        </span>
      )}
    </button>
  );
}
