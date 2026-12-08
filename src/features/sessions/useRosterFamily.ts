// orchestrator-session FR-23 (+ cli-companion FR-38–40, built here — see
// roster-nesting.ts): what the roster needs to paint parent / child families.
//
//   · hydrates every orchestrator in scope once (`orchestrator_get` — the row is
//     a "first view"); live updates arrive through the one event router;
//   · names the orchestrators blocked on you (proposed plan, budget reached) so
//     they join WAITING ON YOU whatever their status;
//   · the per-row lines: an orchestrator's meta line, a child's `via … · step N`.

import { useEffect, useMemo } from 'react';
import type { SessionMeta } from '../../../contract/common';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { orchestratorNeedsYou, orchestratorRosterLine, viaLine } from '../orchestrator/orchestrator';

export interface OrchestratorRowLine {
  text: string;
  needsYou: number;
  attention: boolean;
}

export interface RosterFamily {
  /** Orchestrators that render in WAITING ON YOU (FR-23). */
  attentionIds: ReadonlySet<string>;
  orchestratorLine: (session: SessionMeta) => OrchestratorRowLine | null;
  via: (session: SessionMeta) => string | null;
}

export function useRosterFamily(inScope: readonly SessionMeta[], all: readonly SessionMeta[]): RosterFamily {
  const states = useOrchestratorStore((s) => s.byId);
  const ensure = useOrchestratorStore((s) => s.ensure);

  const orchestratorIds = useMemo(() => inScope.filter((s) => s.orchestrator).map((s) => s.id).join('\u0000'), [inScope]);
  useEffect(() => {
    if (orchestratorIds === '') return;
    for (const id of orchestratorIds.split('\u0000')) void ensure(id);
  }, [orchestratorIds, ensure]);

  return useMemo(() => {
    const childrenOf = new Map<string, SessionMeta[]>();
    for (const s of all) {
      if (!s.parentSessionId) continue;
      const bucket = childrenOf.get(s.parentSessionId);
      if (bucket) bucket.push(s);
      else childrenOf.set(s.parentSessionId, [s]);
    }
    const attentionIds = new Set(inScope.filter((s) => s.orchestrator && orchestratorNeedsYou(states[s.id])).map((s) => s.id));
    return {
      attentionIds,
      orchestratorLine: (session) => (session.orchestrator ? orchestratorRosterLine(states[session.id], childrenOf.get(session.id) ?? []) : null),
      via: (session) => viaLine(session, all, states),
    };
  }, [inScope, all, states]);
}
