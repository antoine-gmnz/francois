// cohorte-native-v4 FR-34 (agent output) — one agent run's record, fetched when
// the feature changes and every 3 s while its drive runs. `null` = no record.

import { useEffect, useState } from 'react';
import type { CohorteRun } from '../../../contract/cohorte-native-v4';
import type { SessionId } from '../../../contract/common';
import { cohorteRun } from '../../lib/api';

export const RUN_POLL_MS = 3_000;

export interface RunArgs {
  root: string;
  projectId: string | null | undefined;
  runId: string | null | undefined;
  sessionId?: SessionId;
  /** changes whenever the feature does (its `updatedAt`), to refetch */
  stamp: string;
  live: boolean;
}

export function useCohorteRun({ root, projectId, runId, sessionId, stamp, live }: RunArgs): CohorteRun | null {
  const [run, setRun] = useState<CohorteRun | null>(null);
  useEffect(() => {
    if (!projectId || !runId) {
      setRun(null);
      return undefined;
    }
    let gone = false;
    const load = () =>
      void cohorteRun({ root, projectId, runId, sessionId }).then((r) => {
        if (!gone && r.ok) setRun(r.data);
      });
    load();
    const id = live ? setInterval(load, RUN_POLL_MS) : undefined;
    return () => {
      gone = true;
      if (id) clearInterval(id);
    };
  }, [root, projectId, runId, sessionId, stamp, live]);
  return run;
}
