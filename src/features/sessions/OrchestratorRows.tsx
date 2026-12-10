// orchestrator FR-20/FR-21 — the roster's orchestrator-specific pieces (Figma 60 "Sidebar /
// Sessions — orchestrator" 331:31089): the orchestrator row's body, the muted placeholder a
// queued fleet step paints under it, and the `via <name> · step n` line a child carries when it
// sits in another band. Placement itself is decided by orchestrator-placement.ts; the words by
// src/lib/orchestrator-attention.ts.

import type { SessionMeta } from '../../../contract/common';
import { formatRelativeTime } from '../../../contract/fleet-board';
import { orchestratorPhase, orchestratorRosterLine } from '../../lib/orchestrator-attention';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { Icon } from '../../ui/Icon';
import { StateIcon } from '../../ui/StateIcon';
import { Tag } from '../../ui/Tag';
import type { QueuedPlaceholder } from './orchestrator-placement';
import { attentionNote } from './roster-row';
import type { SessionState } from './state-groups';
import './sidebar.css';

/** A child painted away from its orchestrator says whose it is (Figma 331:31269). */
export function ViaLine({ text }: { text: string | null | undefined }): JSX.Element | null {
  if (!text) return null;
  return (
    <div className="roster-row__via truncate" title={text}>
      {text}
    </div>
  );
}

/**
 * The orchestrator row: the flow glyph in place of a state glyph, then, by precedence —
 * 1. a pending plan: *Wants to spawn N sessions* (it is why the row sits in NEEDS YOU);
 * 2. its OWN attention (an error, a question, a Cohorte ask): the line any NEEDS YOU row says;
 * 3. *Conducting N sessions · k needs you* while a step is active — under (2) when both hold;
 * 4. otherwise what a row of its status says: the live activity, nothing when settled.
 * An unseen finished turn keeps the `done` tag, as on any settled row.
 */
export function OrchestratorRowBody({
  session,
  state,
  tags,
  now,
  cohorteAsk,
}: {
  session: SessionMeta;
  state: SessionState;
  tags: JSX.Element;
  now: number;
  cohorteAsk: string | null;
}): JSX.Element {
  const fleet = useOrchestratorStore((s) => s.fleets[session.id]);
  const sessions = useStore((s) => s.sessions);
  const since = useStore((s) => s.runningSince.get(session.id));
  const activity = useStore((s) => s.sessionActivity.get(session.id));
  const unseen = useStore((s) => s.unseenTurns[session.id] === true);
  const phase = orchestratorPhase(fleet, sessions);
  const line = orchestratorRosterLine(phase);
  const live = session.status === 'running' || session.status === 'starting';
  const ownAttention = phase.kind !== 'pending' && state === 'attention';

  return (
    <>
      <div className="roster-row__head">
        <span className="roster-row__flow" title="Orchestrator">
          <Icon name="flow" size={13} />
        </span>
        <span className="roster-row__name truncate">{session.name}</span>
        {tags}
        <span className="app-flex-spacer" />
        {unseen && !live && (
          <span className="roster-row__finished" title="Turn finished while you were elsewhere — open to clear">
            done
          </span>
        )}
        <span className={live ? 'roster-row__age roster-row__age--live' : 'roster-row__age'}>
          {formatRelativeTime((live ? since : undefined) ?? session.lastActivityAt, now)}
        </span>
      </div>
      {ownAttention && (
        <div className={session.status === 'error' ? 'roster-row__sub roster-row__sub--danger truncate' : 'roster-row__sub truncate'}>
          {cohorteAsk ?? attentionNote(session)}
        </div>
      )}
      {line ? (
        <div className={phase.kind === 'pending' ? 'roster-row__orch roster-row__orch--pending' : 'roster-row__orch'}>
          <span className="truncate">{line.text}</span>
          {line.needsYou && <span className="roster-row__orch-needs">{line.needsYou}</span>}
        </div>
      ) : (
        !ownAttention && live && activity && <div className="roster-row__sub truncate">{activity}</div>
      )}
    </>
  );
}

/** A queued fleet step, nested under its orchestrator: muted, not a session, not a cursor stop. */
export function QueuedStepRow({ step }: { step: QueuedPlaceholder }): JSX.Element {
  const waits = step.waitsOn.length > 0 ? `Waits on ${step.waitsOn.join(', ')}` : null;
  return (
    <div className="roster-row-wrap roster-row-wrap--nested">
      <div className="roster-row roster-row--queued" title={waits ? `${step.name} · ${waits}` : `${step.name} · queued`}>
        <div className="roster-row__head">
          <StateIcon kind="pending" />
          <span className="roster-row__name roster-row__name--queued truncate">{step.name}</span>
          <Tag className="roster-row__project" title={step.projectName}>
            {step.projectName}
          </Tag>
          <span className="app-flex-spacer" />
          <span className="roster-row__age">queued</span>
        </div>
        {waits && <div className="roster-row__sub truncate">{waits}</div>}
      </div>
    </div>
  );
}
