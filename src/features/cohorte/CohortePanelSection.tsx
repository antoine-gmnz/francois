// cohorte-native-v4 FR-30, redrawn by cohorte-lisible-front (FRAN-81, CL-6) — the session
// panel's Cohorte tab. A session linked to a feature shows that feature: its phase, the card
// that waits (compact), the drive's last lines, its cost. An unlinked one lists what waits in
// its project, one row each. Figma C1 421:44610 / C3 421:45514.

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { SessionPanelSectionProps } from '../../app/session-panel/sections';
import { useCohorteStore, featureStates } from '../../lib/cohorteStore';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { Button } from '../../ui/Button';
import { SidePanelBody, SidePanelEmpty, SidePanelFooter, SidePanelLabel } from '../../ui/SidePanel';
import { Tag } from '../../ui/Tag';
import { openFeature, openTickets } from './actions';
import CohorteWaitList from './CohorteWaitList';
import DriveControls from './DriveControls';
import DriveOutput from './DriveOutput';
import { headline } from './feature-detail';
import { phaseLine, phaseTone } from './feature-layout';
import { driveTail } from './feature-view';
import { isWaitingOnYou, linkedFeature, sessionRoot } from './linkage';
import { driveCaption, panelWaits } from './panel-model';
import PhaseSegments from './PhaseSegments';
import { costLabel } from './settings';
import { linksSession } from './ticket-link';
import { useHeldCp4 } from './useHeldCp4';
import { useTicketLink } from './useTicketLink';
import WaitingCard from './WaitingCard';
import './cohorte.css';
import './cohorte-panel.css';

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
  const ticketLink = useTicketLink();
  const linked = root ? linkedFeature(session, rootState, linksSession(ticketLink, root, session)) : null;
  const now = useElapsedClock(root !== null, linked?.drive?.running ? 1000 : 30_000);
  if (!root) return <SidePanelEmpty>This session is not in a Cohorte project.</SidePanelEmpty>;
  if (linked) return <LinkedFeature root={root} state={linked} sessionId={session.id} now={now} />;

  const waits = panelWaits(featureStates(rootState));
  const onYou = waits.filter((f) => isWaitingOnYou(f.waiting.code)).length;
  return (
    <>
      <SidePanelBody className="cohorte-panel">
        <SidePanelLabel count={onYou > 0 ? <span className="cohorte-panel__waiting">{onYou} waiting</span> : undefined}>Cohorte</SidePanelLabel>
        <h3 className="cohorte-panel__label">Waiting on you · this project</h3>
        {waits.length === 0 ? (
          <p className="cohorte-panel__quiet">Nothing in this project waits on you.</p>
        ) : (
          <CohorteWaitList root={root} sessionId={session.id} states={waits} now={now} />
        )}
      </SidePanelBody>
      <SidePanelFooter>
        <div className="cohorte-panel__foot">
          <Button size="sm" variant="secondary" onClick={() => openTickets(root)}>
            Open tickets
          </Button>
        </div>
      </SidePanelFooter>
    </>
  );
}

function LinkedFeature({ root, state, sessionId, now }: { root: string; state: CohorteFeatureState; sessionId: SessionId; now: number }) {
  const f = state.feature;
  const id = f.ticketId;
  // jira-cohorte-bridge FR-20c: a CP4 proposal held from Jira shows its card even when cohorte's
  // own `waiting` does not say the person is needed.
  const held = useHeldCp4(root, id);
  const cardShown = isWaitingOnYou(state.waiting.code) || state.waiting.code === 'elsewhere' || held != null;
  const head = headline(state, now);
  const line = phaseLine(state, now);
  const tail = driveTail(state.drive);
  const caption = driveCaption(tail, state.drive?.startedAt, now);
  return (
    <>
      <SidePanelBody className="cohorte-panel">
        <SidePanelLabel
          count={
            <span className="cohorte-panel__facts">
              <Tag title={id}>{id}</Tag>
              <span title="Cost so far">{costLabel(f.costUsd)}</span>
            </span>
          }
        >
          Cohorte
        </SidePanelLabel>
        <p className="cohorte-panel__title">{f.title}</p>
        <div className={phaseTone(f, head.tone)}>
          <PhaseSegments feature={f} />
          {!cardShown && (
            <p className="cohorte-phases__line">
              <span className="cohorte-phases__phase">{line.phase}</span>
              {line.step != null && <span className="cohorte-phases__what">· step {line.step} of {line.total}</span>}
            </p>
          )}
        </div>
        {cardShown ? (
          <WaitingCard key={id} root={root} state={state} sessionId={sessionId} compact />
        ) : (
          <p className="cohorte-panel__quiet">{head.detail}</p>
        )}
        <DriveControls root={root} state={state} sessionId={sessionId} />
        {tail.length > 0 && (
          <section className="cohorte-panel__output" aria-label="Agent output">
            <h3 className="cohorte-panel__label">
              Agent output
              {caption && <span className="cohorte-panel__caption">{caption}</span>}
            </h3>
            <DriveOutput tail={tail} now={now} state={state} compact />
          </section>
        )}
      </SidePanelBody>
      <SidePanelFooter>
        <div className="cohorte-panel__foot">
          <Button size="sm" variant="secondary" onClick={() => openFeature(root, id)}>
            Open feature
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openTickets(root)}>
            Tickets
          </Button>
        </div>
      </SidePanelFooter>
    </>
  );
}
