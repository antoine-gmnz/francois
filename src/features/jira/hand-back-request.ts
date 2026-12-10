// jira-tickets FR-29 / FR-36 (JI-7 → JI-8) — the ONE seam between the Ticket tab's
// **Hand back <KEY>…** and the Hand back modal (Figma 65). The tab calls `requestHandBack`; the
// modal registers with `onHandBackRequest` (once, at mount) and opens on each request. Nothing
// else in the tab knows the modal exists.
//
// JI-8: `openHandBack(sessionId)` is the modal's own state — `HandBackHost` (mounted once in App)
// renders the modal for it. Opening it writes nothing to Jira: only the modal's
// **Hand back <KEY>** click does.

import { create } from 'zustand';
import type { JiraIssueId, JiraKey, SessionId } from '../../../contract/common';

export interface HandBackRequest {
  ticketId: JiraIssueId;
  key: JiraKey;
  /** The session whose panel asked — the one the hand-back turns go to (FR-36/FR-37). */
  sessionId: SessionId;
}

type Listener = (request: HandBackRequest) => void;
const listeners = new Set<Listener>();

/** The modal's subscription. Returns the unsubscribe. */
export function onHandBackRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Routes the request to the modal. False when nothing is listening (no modal in this build). */
export function requestHandBack(request: HandBackRequest): boolean {
  if (listeners.size === 0) return false;
  for (const l of listeners) l(request);
  return true;
}

interface HandBackRequestState {
  sessionId: SessionId | null;
}

export const useHandBackRequest = create<HandBackRequestState>(() => ({ sessionId: null }));

export function openHandBack(sessionId: SessionId): void {
  useHandBackRequest.setState({ sessionId });
}

export function closeHandBack(): void {
  useHandBackRequest.setState({ sessionId: null });
}
