// FRAN-47: the transcript's subagent runs, handed from ConversationView to
// SubagentLine without passing through Turn. The agent drill-in provides its
// own (FRAN-55); null elsewhere, where each dispatch draws its own line.
import { createContext } from 'react';
import type { SessionId } from '../../../contract/common';
import type { SubagentRunSlot } from './subagent-line';

export interface SubagentRuns {
  sessionId: SessionId;
  runs: ReadonlyMap<string, SubagentRunSlot>;
}

export const SubagentRunsContext = createContext<SubagentRuns | null>(null);
