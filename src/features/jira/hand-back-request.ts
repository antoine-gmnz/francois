// jira-tickets FR-29 / FR-36 (JI-7 → JI-8) — the ONE entry point to the Hand back modal (Figma 65).
// The Ticket tab's **Hand back <KEY>…** footer (and anything else that offers it) calls
// `requestHandBack`; `HandBackHost` (mounted once in App) renders the modal for the requested
// session. Opening it writes nothing to Jira: only the modal's **Hand back <KEY>** click does.

import { create } from 'zustand';
import type { JiraKey, SessionId, TicketIdentity } from '../../../contract/common';

export interface HandBackRequest extends TicketIdentity {
  key: JiraKey;
  /** The session whose panel asked — the one the hand-back turns go to (FR-36/FR-37). */
  sessionId: SessionId;
}

interface HandBackRequestState {
  sessionId: SessionId | null;
}

export const useHandBackRequest = create<HandBackRequestState>(() => ({ sessionId: null }));

/** Opens the modal on `request.sessionId` (the modal reads the session's own ticket). */
export function requestHandBack(request: HandBackRequest): void {
  useHandBackRequest.setState({ sessionId: request.sessionId });
}

export function closeHandBack(): void {
  useHandBackRequest.setState({ sessionId: null });
}
