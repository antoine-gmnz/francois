// orchestrator FR-21 — the ids of every orchestrator whose plan waits on you, for the app-wide
// "needs you" surfaces (`sessionNeedsYou`). Subscribes to the two store slices it joins and
// memoizes the Set, so a selector never hands React a fresh object per render.

import { useMemo } from 'react';
import type { SessionId } from '../../../contract/common';
import { pendingOrchestratorIds } from '../orchestrator-attention';
import { useOrchestratorStore } from '../orchestratorStore';
import { useStore } from '../store';

export function usePendingOrchestratorIds(): ReadonlySet<SessionId> {
  const sessions = useStore((s) => s.sessions);
  const fleets = useOrchestratorStore((s) => s.fleets);
  return useMemo(() => pendingOrchestratorIds(sessions, fleets), [sessions, fleets]);
}
