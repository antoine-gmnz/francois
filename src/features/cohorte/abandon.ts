// cohorte-abandon — "Abandon…" outside a checkpoint card. Cohorte's
// `checkpoint <t> abandon` takes no checkpoint: it stops the feature's run,
// marks it `abandoned` and puts the ticket back in the backlog, whatever the
// phase. So the allow-list below is ours: only phases where nothing has been
// merged yet. An unknown phase offers nothing.

import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { cardKind } from './waiting-card';

export const ABANDONABLE_PHASES: readonly string[] = [
  'provisioning',
  'framing',
  'freezing',
  'cp1',
  'autopilot',
  'building',
  'checkpoint',
  'cp2',
  'cp3',
  'pr',
  'failed',
];

/**
 * - `abandon`: open the confirmation strip on `checkpoint <t> abandon`.
 * - `take-over`: a live drive holds the feature's lease, and Cohorte refuses an abandon from another
 *   process. Taking over lands it at CP2 (the stage in flight is marked stopped), where Abandon is offered.
 * - `null`: nothing to offer here — a finished / merging feature, or the waiting card on screen already
 *   carries the move (CP1/CP2/CP3 Abandon…, driven-elsewhere Take over…).
 */
export type AbandonOffer = 'abandon' | 'take-over' | null;

export function abandonOffer(state: CohorteFeatureState, ui: { cardShown: boolean }): AbandonOffer {
  if (!ABANDONABLE_PHASES.includes(state.feature.phase)) return null;
  const kind = cardKind(state);
  if (ui.cardShown && (kind === 'cp1' || kind === 'cp2' || kind === 'cp3' || kind === 'elsewhere')) return null;
  if (state.drive?.running === true || state.waiting.code === 'elsewhere') return 'take-over';
  return 'abandon';
}

export const TAKE_OVER_FIRST =
  'A drive holds this feature, so Cohorte would refuse to abandon it. Take over first: the feature stops at CP2, where you can abandon it.';
