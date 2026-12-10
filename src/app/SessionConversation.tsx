// The SESSION tab body for one session: an orchestrator (SessionMeta.orchestrator, FR-1) gets the
// Conductor + right-column layout (orchestrator FR-26); every other session gets the bare
// ConversationView, unwrapped and with no extra props, so it renders exactly as before.
// Both SESSION call sites (SessionViewHost's held transcripts, SplitPane's session branch) go
// through here.

import ConversationView, { type ConversationViewProps } from '../features/conversation/ConversationView';
import { useStore } from '../lib/store';
import OrchestratorSessionView from './OrchestratorSessionView';

export default function SessionConversation(props: ConversationViewProps) {
  // A boolean selector: the kind is fixed at creation, so this never re-renders on churn.
  const isOrchestrator = useStore((s) => s.sessions.some((x) => x.id === props.sessionId && x.orchestrator !== undefined));
  return isOrchestrator ? <OrchestratorSessionView {...props} /> : <ConversationView {...props} />;
}
