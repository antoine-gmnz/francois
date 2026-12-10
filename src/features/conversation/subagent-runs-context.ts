// FRAN-47: the transcript's subagent runs, handed from ConversationView to
// SubagentLine without passing through Turn. Null outside the session
// transcript (an agent tab's trail), where each dispatch draws its own line.
import { createContext } from 'react';
import type { SessionId } from '../../../contract/common';
import type { SubagentRunSlot } from './subagent-line';

export interface SubagentRuns {
  sessionId: SessionId;
  runs: ReadonlyMap<string, SubagentRunSlot>;
}

export const SubagentRunsContext = createContext<SubagentRuns | null>(null);
