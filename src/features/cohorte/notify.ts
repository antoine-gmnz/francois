// cohorte-native-v4 FR-36 — which feature transitions earn a desktop notice.
//
// Driven by `feature.changed` only: a `snapshot` is a full read after (re)start
// and must never notify for something that was already waiting. The core
// supplies `previousWaiting`, so the decision is a pure comparison.

import type { CohorteEvent, CohorteWaitingCode } from '../../../contract/cohorte-native-v4';
import { askLine, cardKind } from './waiting-card';

export interface CohorteNotice {
  body: string;
  /** `attention` = blocked on you (cue + toggle); `turnDone` = a failure (gated on focus like a settled turn). */
  class: 'attention' | 'turnDone';
  ticket: string;
  /** audio-cues class "attention" rings for the first three transitions, not for a failure */
  cue: boolean;
}

const ATTENTION: readonly CohorteWaitingCode[] = ['checkpoint', 'lead', 'question', 'lost'];

type FeatureChanged = Extract<CohorteEvent, { type: 'feature.changed' }>;

export function noticeFor(e: FeatureChanged): CohorteNotice | null {
  const code = e.state.waiting.code;
  if (code === e.previousWaiting) return null;
  const ticket = e.state.feature.ticketId;
  if (code === 'error') return { body: `Cohorte — ${ticket} failed`, class: 'turnDone', ticket, cue: false };
  if (!ATTENTION.includes(code)) return null;
  const body =
    code === 'question'
      ? `Cohorte — ${ticket} asks a question`
      : code === 'lead'
        ? `Cohorte — the lead has a question on ${ticket}`
        : code === 'lost'
        ? `Cohorte — the driver of ${ticket} stopped`
        : cardKind(e.state) === 'cp2' || cardKind(e.state) === 'cp1' || cardKind(e.state) === 'cp3'
          ? `Cohorte — ${askLine(e.state).replace(`${ticket} · `, `${ticket} is at `)}`
          : `Cohorte — ${ticket} is waiting on you`;
  return { body, class: 'attention', ticket, cue: true };
}
