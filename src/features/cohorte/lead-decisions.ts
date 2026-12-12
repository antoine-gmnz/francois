// cohorte-lisible-front FR-12/FR-13 (FRAN-82, CL-7) — what the lead settled before the plan,
// as the CP1 card lists it. Figma C4 427:45526, "What the lead decided".

import type { CohorteDecision, CohorteFeature } from '../../../contract/cohorte-native-v4';
import { clock, decidedBy } from './feature-detail';

const CHECKPOINT = /^cp\d$/i;
/** Who a person answers as: at the terminal, or through a relay (`remote`) or cohorte's page (`ui`). */
const PERSON = new Set(['human', 'remote', 'ui']);

/**
 * The decisions taken while the ticket was framed. Cohorte writes the run's stage on each one —
 * empty for the lead — so a checkpoint answer (`cpN`) and a later run's decision (after a reframe) go.
 */
export function leadDecisions(f: CohorteFeature): CohorteDecision[] {
  const laterRuns = new Set((f.stages ?? []).map((s) => s.stage).filter((s) => s !== 'lead'));
  return (f.decisions ?? []).filter((d) => !CHECKPOINT.test(d.stage) && !laterRuns.has(d.stage));
}

/** `spec §5`, `you, 17:05`, else who decided. */
export function sourceTag(d: CohorteDecision, now: number): string {
  const kind = d.source?.kind.trim() ?? '';
  if (PERSON.has(kind) || ((!kind || kind === 'none') && PERSON.has(d.by))) {
    const at = clock(d.at, now);
    return at ? `you, ${at}` : 'you';
  }
  if (kind && kind !== 'none') return d.source?.ref ? `${kind} ${d.source.ref}` : kind;
  return decidedBy(d.by);
}

/** What the decision leaned on, in full. */
export function sourceTitle(d: CohorteDecision): string | undefined {
  return [d.source?.quote && `“${d.source.quote}”`, d.rationale].filter(Boolean).join('\n') || undefined;
}
