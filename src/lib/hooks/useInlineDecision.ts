// The ONE path every inline Allow / Deny takes — the roster's approval card, the Overview's
// approval card and the orchestrator's Fleet card (orchestrator FR-22: "the same inline Allow /
// Deny as any NEEDS YOU row"). It answers the parked ask through permission-guardrails'
// `permissions_decide`, guarded by request-replies so a reply already sent (or a request already
// resolved) is never sent twice. Once-only decisions: "always" writes a rule, which is a trust
// decision that belongs beside the full tool input in the transcript's own card.
//
// The card clears itself on `permission.resolved`; a failure has to say so in place, since the
// card is the only thing on screen that asked — hence `failed`.

import { useState, useSyncExternalStore } from 'react';
import type { PermissionDecision, SessionMeta } from '../../../contract/common';
import { permissionsDecide } from '../api';
import { inlineDecisionActions, type PermissionAction } from '../permission-actions';
import { requestReplyAvailable, submitRequestReply, subscribeRequestReplies } from '../request-replies';
import type { RosterAsk } from '../rosterStore';
import { useStore } from '../store';

export interface InlineDecision {
  /** The once-only actions the ask offers, allows first. */
  actions: PermissionAction[];
  /** False once a reply was sent, from this surface or another, or the request left pending. */
  writable: boolean;
  inFlight: boolean;
  failed: string | null;
  decide: (decision: PermissionDecision) => void;
}

export function useInlineDecision(
  session: SessionMeta,
  parked: RosterAsk,
  filter: (action: PermissionAction) => boolean = () => true,
): InlineDecision {
  const [inFlight, setInFlight] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const available = () => requestReplyAvailable(session, parked.blockId);
  const writable = useSyncExternalStore(subscribeRequestReplies, available, available);
  const actions = inlineDecisionActions(parked.ask.allowedDecisions).filter(filter);

  const decide = (decision: PermissionDecision) => {
    if (inFlight || !writable || !actions.some((a) => a.decision === decision)) return;
    setInFlight(true);
    setFailed(null);
    void submitRequestReply(
      useStore.getState().sessions.find((s) => s.id === session.id),
      parked.blockId,
      () => permissionsDecide(session.id, parked.blockId, decision, 'local'),
    ).then((res) => {
      setInFlight(false);
      if (!res.ok) setFailed(res.error.message);
    });
  };

  return { actions, writable, inFlight, failed, decide };
}
