// The session header — redesign "Graphite & Signal", Figma 01 · Session "Session
// header" (131:512). It replaces the 7a/10a full-bleed session row and sits at
// the top of the main column, above the transcript. Everything here is scoped to
// the FOCUSED pane's session.
//
//   left   name (Title; click → session settings) + the state chip
//          ("Running · 04:12"), then the meta line: branch / worktree (or the
//          cwd leaf), plus the provenance chips — wsl, cloud, remote control
//   right  the Conversation / Changes / Terminal segmented tabs, then the
//          session's dynamic tabs (extensions `◈`, subagent / workflow runs),
//          `Stop` while a turn is in flight, and the session-panel toggle (`]`)
//
// What moved out of this row with the redesign, and where it lives now:
//  · the run chip (model · effort · permission) → the composer;
//  · the context bar → the session panel's footer;
//  · the layout segments → the app bar;
//  · the project switcher → the roster's scope control (ScopeControl.tsx);
//  · the roster fold chevron → the roster footer / the rail / `[`.

import { useEffect, useRef, useState } from 'react';
import type { SessionMeta } from '../../contract/common';
import type { FleetState } from '../../contract/orchestrator';
import { formatElapsed } from '../../contract/conversation-view';
import { isBusyStatus } from '../../contract/fleet-board';
import type { ExtensionId } from '../../contract/extensions';
import { CloudChip } from '../features/cloud-sessions/CloudChip';
import ExtensionsBarMenu from '../features/extensions/ExtensionsBarMenu';
import { RemoteControlBadge } from '../features/remote/RemoteControlBadge';
import { activeRetry, retryLabel } from '../features/sessions/retry-status';
import { worktreeChipLabel } from '../features/sessions/worktree';
import { TicketKey } from '../features/jira/TicketKey';
import { hostHeaderLine } from '../features/cohorte/host-line';
import { useHostFeature } from '../features/cohorte/useHostFeature';
import { formatActiveMs, ticketActiveMs } from '../features/jira/ticket-roster';
import { useJiraStore } from '../lib/jiraStore';
import { refUid } from '../lib/ticket-uid';
import { agentTabLabel, tabIdFor, type AgentTabRef } from '../lib/agent-tab';
import { orchestratorSetPaused, orchestratorStopAll, sessionInterrupt } from '../lib/api';
import { useElapsedClock } from '../lib/hooks/useElapsedClock';
import { useTimedError } from '../lib/hooks/useTimedError';
import { useOrchestratorStore } from '../lib/orchestratorStore';
import { useWindowWidth } from '../lib/hooks/useWindowWidth';
import { sessionCapability } from '../lib/runtimeCapability';
import { useStore, type MainTab } from '../lib/store';
import { useSessionPanelOpen } from '../lib/hooks/useSessionPanelOpen';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { StateIcon } from '../ui/StateIcon';
import { WatchedStateIcon } from '../ui/WatchedStateIcon';
import { sessionStateLabel, stateKindForStatus } from '../ui/state-kind';
import { orchestratorControls, orchestratorCrumb, orchestratorPill, sessionMetaLine } from './session-header';
import './session-header.css';
import { extTabDisplay, topbarTier } from './topbar';
import ViewSwitcher from './ViewSwitcher';

export interface SessionHeaderProps {
  /** The FOCUSED pane's session — null when nothing is selected. */
  active: SessionMeta | null;
  mainTab: MainTab;
  setMainTab: (t: MainTab) => void;
  diffCount: number;
  agentTabs: AgentTabRef[];
  closeAgentTab: (agentId: string) => void;
  openExtTab: (extensionId: ExtensionId) => void;
  home: string;
}

export default function SessionHeader({
  active,
  mainTab,
  setMainTab,
  diffCount,
  agentTabs,
  closeAgentTab,
  openExtTab,
  home,
}: SessionHeaderProps) {
  // The clock ticks only while the focused session's turn is in flight, and only
  // here — ticking it at the tree's root re-rendered every mounted pane.
  const busy = active !== null && isBusyStatus(active.status);
  // orchestrator FR-21/FR-26: the fleet and the siblings its pill reads — only for an orchestrator.
  const isOrchestrator = active?.orchestrator !== undefined;
  const fleet = useOrchestratorStore((s) => (active && isOrchestrator ? s.fleets[active.id] : undefined));
  const sessions = useStore((s) => (isOrchestrator ? s.sessions : NO_SESSIONS));
  const projects = useStore((s) => s.projects);
  const orchPill = active && isOrchestrator ? orchestratorPill(active, fleet, sessions) : null;
  const clockNow = useElapsedClock(busy || orchPill?.ticks === true);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const setSessionSettingsId = useStore((s) => s.setSessionSettingsId);
  const showSessionPanel = useSessionPanelOpen();
  const setSessionPanelTab = useStore((s) => s.setSessionPanelTab);
  // jira-tickets FR-25b: a ticket session's settled pill reads the ticket's active time (JI-8 fills it).
  const ticketUid = active?.ticket ? refUid(active.ticket) : undefined;
  const activeMs = ticketActiveMs(useJiraStore((s) => (ticketUid ? s.work[ticketUid] : undefined)));
  const toggleSessionPanel = useStore((s) => s.toggleSessionPanel);
  // jira-cohorte-bridge FR-9c: a host's second line follows its cohorte feature.
  const host = useHostFeature(active);
  // Split panes carry their own tab strips; a view control here would be a third,
  // ambiguous one, so it steps aside while split.
  const split = useStore((s) => s.extraPanes.length > 0);
  const tier = topbarTier(useWindowWidth());
  // The agent strip scrolls on its own, so the open tab must not end up out of view.
  const agentsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    agentsRef.current
      ?.querySelector('.session-header__agent--on')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [mainTab, agentTabs.length]);

  const openView = (tab: MainTab) => {
    setFocusedPane('main');
    setMainTab(tab);
  };

  if (!active) {
    return (
      <div className="session-header session-header--empty">
        <span className="session-header__placeholder">No session selected</span>
        <span className="session-header__spacer" />
        <PanelToggle on={showSessionPanel} onToggle={toggleSessionPanel} />
      </div>
    );
  }

  const elapsedMs = busy ? clockNow - active.startedAt : Math.max(0, active.lastActivityAt - active.startedAt);
  const kind = stateKindForStatus(active.status);
  const retry = activeRetry(active);
  const meta = active.orchestrator
    ? (() => {
        const crumb = orchestratorCrumb(active, projects);
        return { branch: crumb, text: crumb, title: crumb };
      })()
    : sessionMetaLine(active, home, active.worktree ? worktreeChipLabel(active.worktree) : null, host ? hostHeaderLine(host.state.feature) : null);

  return (
    <div className="session-header-box">
    <div className="session-header">
      <div className="session-header__title">
        <div className="session-header__name-row">
          {active.ticket && (
            // FR-25b: the key before the name; it opens the Ticket tab.
            <button
              type="button"
              className="session-header__ticket"
              title={`${active.ticket.key} · ${active.ticket.summary} — open the Ticket tab`}
              onClick={() => setSessionPanelTab('ticket')}
            >
              <TicketKey value={active.ticket.key} />
            </button>
          )}
          <button
            type="button"
            className="session-header__name truncate"
            title={`${active.name} — session settings · ⌘,`}
            onClick={() => setSessionSettingsId(active.id)}
          >
            {active.name}
          </button>
          {isOrchestrator && (
            <span className="session-header__orch-tag">
              <Icon name="flow" size={11} />
              Orchestrator
            </span>
          )}
          {orchPill ? (
            // Conducting ticks from the orchestrator session's own start (SessionMeta.startedAt is
            // per session): the earliest active step's start is not on the wire.
            <span className={`session-header__state session-header__state--${orchPill.tone === 'attention' ? 'approval' : 'running'}`}>
              <StateIcon kind={orchPill.tone === 'attention' ? 'approval' : 'running'} size={11} />
              {orchPill.text}
              {orchPill.ticks && ` · ${formatElapsed(clockNow - active.startedAt)}`}
            </span>
          ) : retry ? (
            // audit C4: a turn waiting out a provider retry reads as such, not "Running"
            <span className="session-header__state session-header__state--retrying" title={`Turn running ${formatElapsed(elapsedMs)}`}>
              <StateIcon kind={kind} size={11} />
              {retryLabel(retry, clockNow)}
            </span>
          ) : (
            <span className={`session-header__state session-header__state--${kind}`}>
              <StateIcon kind={kind} size={11} />
              {sessionStateLabel(active.status)}
              {busy && ` · ${formatElapsed(elapsedMs)}`}
              {!busy && activeMs !== null && ` · ${formatActiveMs(activeMs)} active`}
            </span>
          )}
        </div>
        <div className="session-header__meta" title={meta.title}>
          {meta.branch !== null && <Icon name="branch" size={12} />}
          <span className="session-header__meta-text truncate">{meta.text}</span>
          {active.runtime === 'wsl' && <span className="session-header__chip">wsl</span>}
          {active.cloud && <CloudChip cloud={active.cloud} />}
          <RemoteControlBadge key={active.id} sessionId={active.id} capability={sessionCapability(active, 'remoteControl')} />
        </div>
      </div>

      <span className="session-header__spacer" />

      {!split && (
        <div className="session-header__tabs">
          <ViewSwitcher active={mainTab} diffCount={diffCount} onSelect={openView} />

          <ExtensionsBarMenu display={extTabDisplay(tier)} mainTab={mainTab} root={active.cwd} openExtTab={openExtTab} />

          {/* agent-tab FR-12: one chip per opened subagent / workflow run — content,
              not chrome, hence their own close affordance. They scroll in their
              own strip, so any number of runs cannot push the header wider. */}
          <div ref={agentsRef} className="session-header__agents">
          {agentTabs.map((t) => (
            <span
              key={tabIdFor(t)}
              title={t.name}
              onClick={() => openView(tabIdFor(t) as MainTab)}
              className={mainTab === tabIdFor(t) ? 'session-header__agent session-header__agent--on' : 'session-header__agent'}
            >
              <WatchedStateIcon status={t.status} size={12} name={t.name} />
              {extTabDisplay(tier) !== 'folded' && <span className="truncate">{agentTabLabel(t.name)}</span>}
              <span
                role="button"
                aria-label="close tab"
                title="close tab · w"
                className="session-header__agent-close"
                onClick={(e) => {
                  e.stopPropagation();
                  closeAgentTab(t.id);
                }}
              >
                <Icon name="x" size={10} />
              </span>
            </span>
          ))}
          </div>
        </div>
      )}

      {isOrchestrator ? (
        <OrchestratorControls key={active.id} orchestratorId={active.id} busy={busy} fleet={fleet} />
      ) : busy && (
        <Button className="session-header__stop" title="interrupt this turn · ⌃C" onClick={() => void sessionInterrupt(active.id)}>
          <Icon name="stop" size={12} className="session-header__stop-glyph" />
          Stop
        </Button>
      )}

      <PanelToggle on={showSessionPanel} onToggle={toggleSessionPanel} />
    </div>
    </div>
  );
}

const NO_SESSIONS: SessionMeta[] = [];

/**
 * orchestrator FR-18/FR-26 — *Pause fleet / Resume* and *Stop all* in place of `Stop`. Both answer
 * with the fleet, which goes into the orchestratorStore (never over a newer `fleet.update`).
 */
function OrchestratorControls({ orchestratorId, busy, fleet }: { orchestratorId: string; busy: boolean; fleet: FleetState | undefined }) {
  const [pending, setPending] = useState<'pause' | 'stop' | null>(null);
  const { error, setError, schedule } = useTimedError();
  const controls = orchestratorControls(busy, fleet);
  const run = async (which: 'pause' | 'stop') => {
    if (pending) return;
    setPending(which);
    setError(null);
    const call =
      which === 'pause'
        ? () => orchestratorSetPaused({ orchestratorId, paused: !(fleet?.paused ?? false) })
        : () => orchestratorStopAll({ orchestratorId });
    const res = await useOrchestratorStore.getState().runFleetCommand(orchestratorId, call);
    setPending(null);
    if (!res.ok) {
      setError(res.error.message);
      schedule(() => setError(null), 4000);
    }
  };
  return (
    <>
      {error && (
        <span className="session-header__orch-error truncate" title={error}>
          {error}
        </span>
      )}
      {controls.pause && (
        <Button
          className="session-header__fleet-btn"
          title={controls.pause === 'Resume' ? 'Let queued sessions start again' : 'Hold the queue — running sessions continue'}
          busy={pending === 'pause'}
          disabled={pending !== null}
          onClick={() => void run('pause')}
        >
          {controls.pause}
        </Button>
      )}
      {controls.stopAll && (
        <Button
          className="session-header__fleet-btn"
          title="Brake the orchestrator and every busy session it spawned, then pause the fleet"
          busy={pending === 'stop'}
          disabled={pending !== null}
          onClick={() => void run('stop')}
        >
          <Icon name="stop" size={12} className="session-header__stop-glyph" />
          Stop all
        </Button>
      )}
    </>
  );
}

function PanelToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <IconButton size={30} framed on={on} title={on ? 'Hide the session panel · ]' : 'Show the session panel · ]'} onClick={onToggle}>
      <Icon name="panel-right" size={15} />
    </IconButton>
  );
}
