// The last known line of a settled session. No store keeps it — the roster's activity line is
// cleared when a turn settles — so it is read once off the tail of the transcript, and again when
// the session settles after another turn.

import { useEffect, useState } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { getTranscript } from '../../lib/api';
import { lastSaid } from './fleet-card-view';

/** Enough to reach past the tool rows a turn may close on. */
const TAIL = 20;

export function useLastSaid(child: SessionMeta | null): string | null {
  const [line, setLine] = useState<string | null>(null);
  const id = child?.id;
  const busy = child?.status === 'running' || child?.status === 'starting';
  useEffect(() => {
    if (!id || busy) return undefined;
    let live = true;
    getTranscript(id, { limit: TAIL }).then(
      (res) => {
        if (live && res.ok) setLine(lastSaid(res.data.blocks));
      },
      () => undefined, // unreachable core: the card keeps the line it has
    );
    return () => {
      live = false;
    };
  }, [id, busy]);
  return line;
}
