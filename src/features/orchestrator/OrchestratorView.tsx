// orchestrator-session FR-22 — an orchestrator's main pane: the CONDUCTOR (its
// own transcript and composer, 452px) beside the FLEET (one card per plan step).
// Figma 60 · Conducting `330:30603`, 61 · Spawn plan — approval `334:30777`
// (light L60 `335:31569`, L61 `335:31928`).
//
// The session panel starts closed on an orchestrator (`]` still opens it): on
// becoming visible it is folded WITHOUT persisting, and the user's own saved
// preference comes back when the pane stops showing this session.

import { useEffect, useRef } from 'react';
import type { SessionId } from '../../../contract/common';
import { useSessionMeta } from '../../lib/hooks/useSessionMeta';
import { parseSessionPanelOpen } from '../../lib/sessionPanelStore';
import { useStore } from '../../lib/store';
import ConversationView from '../conversation/ConversationView';
import { ConductorTail } from './ConductorTail';
import { Fleet } from './Fleet';
import { isApproveChord } from './orchestrator';
import './orchestrator.css';
import { useChildren, useOrchestrator } from './useOrchestrator';
import { useDraftPlan } from './useDraftPlan';

function persistedPanelOpen(): boolean {
  try {
    return parseSessionPanelOpen(localStorage.getItem('francois.sessionPanel'));
  } catch {
    return true;
  }
}

/** FR-22: fold the session panel while an orchestrator is on screen; give the saved preference back after. */
function usePanelStartsClosed(visible: boolean): void {
  useEffect(() => {
    if (!visible) return;
    useStore.setState({ showSessionPanel: false });
    return () => useStore.setState({ showSessionPanel: persistedPanelOpen() });
  }, [visible]);
}

export default function OrchestratorView({
  sessionId,
  visible,
  onOpenShell,
}: {
  sessionId: SessionId;
  visible: boolean;
  onOpenShell: () => void;
}) {
  const meta = useSessionMeta(sessionId);
  const { state, error } = useOrchestrator(sessionId);
  const children = useChildren(sessionId);
  const config = meta?.orchestrator;
  const plan = state?.plan ?? null;
  const draft = useDraftPlan(sessionId, plan, config, state?.spawnedTotal ?? 0);
  usePanelStartsClosed(visible);

  // ⌘⏎ approves a proposed plan while this pane is on screen (design brief §Keyboard).
  const proposed = plan?.state === 'proposed';
  const decideRef = useRef(draft.decide);
  decideRef.current = draft.decide;
  useEffect(() => {
    if (!visible || !proposed) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isApproveChord(e)) return;
      e.preventDefault();
      e.stopPropagation();
      void decideRef.current('approve');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, proposed]);

  return (
    <div className="orch">
      <section className="orch__conductor" aria-label="Conductor">
        <div className="orch__label-row">
          <span className="orch__label">Conductor</span>
          <span className="orch__model">{meta?.model.label}</span>
        </div>
        <div className="orch__conversation">
          <ConversationView
            sessionId={sessionId}
            visible={visible}
            onOpenShell={onOpenShell}
            idlePlaceholder={proposed ? 'Change the plan…' : 'Steer the orchestrator…'}
            transcriptTail={
              state && config ? (
                <ConductorTail state={state} config={config} childSessions={children} draft={draft} />
              ) : null
            }
          />
        </div>
      </section>
      <Fleet sessionId={sessionId} state={state} error={error} config={config} childSessions={children} draft={draft} />
    </div>
  );
}
