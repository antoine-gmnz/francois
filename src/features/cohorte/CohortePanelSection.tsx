// cohorte-native-v4 FR-30 — the session panel's Cohorte tab. A session linked to
// a feature shows that feature (phase, the card that waits, the drive's last
// lines, cost); an unlinked one shows what waits in its project.

import type { SessionMeta } from '../../../contract/common';
import type { SessionPanelSectionProps } from '../../app/session-panel/sections';
import { useCohorteStore, featureStates } from '../../lib/cohorteStore';
import { useJiraStore } from '../../lib/jiraStore';
import { Button } from '../../ui/Button';
import { SidePanelBody, SidePanelEmpty, SidePanelLabel } from '../../ui/SidePanel';
import { Tag } from '../../ui/Tag';
import { openFeature, openTickets } from './actions';
import { driveTail, phaseStrip } from './feature-view';
import { isWaitingOnYou, linkedFeature, sessionRoot } from './linkage';
import { costLabel } from './settings';
import DriveControls from './DriveControls';
import { useHeldCp4 } from './useHeldCp4';
import WaitingCard from './WaitingCard';
import './cohorte.css';

/** The tab's compact figure: how many features wait on you in this session's project. */
export function CohorteBadge({ session }: { session: SessionMeta }) {
  const count = useCohorteStore((s) => {
    const root = sessionRoot(session, s.detections);
    return root ? featureStates(s.roots[root]).filter((f) => isWaitingOnYou(f.waiting.code)).length : 0;
  });
  return count > 0 ? <>{count}</> : null;
}

export default function CohortePanelSection({ session }: SessionPanelSectionProps) {
  const detections = useCohorteStore((s) => s.detections);
  const root = sessionRoot(session, detections);
  const rootState = useCohorteStore((s) => (root ? s.roots[root] : undefined));
  // jira-cohorte-bridge FR-9b: a host's Cohorte tab shows its ticket's feature (bridge on only).
  const ticketLink = useJiraStore((s) => (s.settings?.enabled ?? false) && (s.cohorte?.enabled ?? false));
  const linkedNow = root ? linkedFeature(session, rootState, ticketLink) : null;
  // jira-cohorte-bridge FR-20c: a CP4 proposal held from Jira shows its card even when cohorte's
  // own `waiting` does not say the person is needed.
  const held = useHeldCp4(root, linkedNow?.feature.ticketId ?? null);
  if (!root) return <SidePanelEmpty>This session is not in a Cohorte project.</SidePanelEmpty>;

  const linked = linkedNow;
  if (linked) {
    const id = linked.feature.ticketId;
    const strip = phaseStrip(linked.feature.phase);
    const tail = driveTail(linked.drive);
    return (
      <SidePanelBody>
        <SidePanelLabel count={costLabel(linked.feature.costUsd)}>{id}</SidePanelLabel>
        <div className="cohorte-panel__title">{linked.feature.title}</div>
        <div className="cohorte-strip" aria-label={`Phase ${linked.feature.phase}`}>
          {strip.steps.map((s) => (
            <span key={s.id} className={`cohorte-strip__seg cohorte-strip__seg--${s.state}`} title={s.id} />
          ))}
        </div>
        <div className="cohorte-panel__meta">
          <Tag>{strip.terminal ?? linked.feature.phase}</Tag>
          <Button size="sm" variant="ghost" onClick={() => openFeature(root, id)}>
            Open feature
          </Button>
        </div>
        {isWaitingOnYou(linked.waiting.code) || linked.waiting.code === 'elsewhere' || held ? (
          <WaitingCard root={root} state={linked} sessionId={session.id} compact />
        ) : (
          <p className="cohorte-panel__quiet">Nothing waits on you here.</p>
        )}
        <DriveControls root={root} state={linked} sessionId={session.id} />
        {tail.length > 0 && (
          <>
            <SidePanelLabel>Drive</SidePanelLabel>
            <pre className="cohorte-tail">{tail.join('\n')}</pre>
          </>
        )}
      </SidePanelBody>
    );
  }

  const waiting = featureStates(rootState).filter((f) => isWaitingOnYou(f.waiting.code) || f.waiting.code === 'elsewhere');
  return (
    <SidePanelBody>
      <SidePanelLabel count={waiting.length}>Waiting on you</SidePanelLabel>
      {waiting.length === 0 && <p className="cohorte-panel__quiet">Nothing in this project waits on you.</p>}
      {waiting.map((f) => (
        <WaitingCard key={f.feature.id} root={root} state={f} sessionId={session.id} compact />
      ))}
      <div className="cohorte-panel__meta">
        <Button size="sm" variant="secondary" onClick={() => openTickets(root)}>
          Open tickets
        </Button>
      </div>
    </SidePanelBody>
  );
}
