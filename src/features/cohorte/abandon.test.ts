// cohorte-abandon — where "Abandon…" is offered outside a checkpoint card, as pure data.

import { describe, expect, it } from 'vitest';
import { abandonOffer, ABANDONABLE_PHASES } from './abandon';
import { featureState } from './cohorte.testutil';

const at = (phase: string, waiting: Parameters<typeof featureState>[0] = { code: 'none', word: phase }, over: Parameters<typeof featureState>[2] = {}) =>
  featureState(waiting, { phase }, over);

describe('abandonOffer', () => {
  it('offers Abandon on every pre-merge phase nothing drives', () => {
    for (const phase of ABANDONABLE_PHASES) expect(abandonOffer(at(phase), { cardShown: false })).toBe('abandon');
  });

  it('never on a merge, an acceptance, a finished feature or a phase it does not know', () => {
    for (const phase of ['shipping', 'merging', 'closing', 'done', 'abandoned', 'some-future-phase']) {
      expect(abandonOffer(at(phase), { cardShown: false })).toBeNull();
    }
  });

  it('asks to take over first while a drive holds the feature (Cohorte refuses the abandon then)', () => {
    const live = at('autopilot', { code: 'none', word: 'autopilot' }, { drive: { pid: 9, log: 'l', running: true, tail: [] } });
    expect(abandonOffer(live, { cardShown: false })).toBe('take-over');
    expect(abandonOffer(at('autopilot', { code: 'elsewhere', word: 'elsewhere' }), { cardShown: false })).toBe('take-over');
  });

  it('a finished drive does not block', () => {
    const idle = at('autopilot', { code: 'none', word: 'autopilot' }, { drive: { pid: 9, log: 'l', running: false, tail: [] } });
    expect(abandonOffer(idle, { cardShown: false })).toBe('abandon');
  });

  it('defers to the waiting card when one is on screen and already carries the move', () => {
    expect(abandonOffer(at('cp1', { code: 'checkpoint', word: 'cp1' }), { cardShown: true })).toBeNull();
    expect(abandonOffer(at('cp2', { code: 'question', word: 'question' }), { cardShown: true })).toBeNull();
    expect(abandonOffer(at('autopilot', { code: 'elsewhere', word: 'elsewhere' }), { cardShown: true })).toBeNull();
    // a lead wait's card has only Reply: Abandon stays available beside it
    expect(abandonOffer(at('framing', { code: 'lead', word: 'lead' }), { cardShown: true })).toBe('abandon');
  });

  it('without a card (the tickets list) a checkpoint still offers it', () => {
    expect(abandonOffer(at('cp2', { code: 'checkpoint', word: 'cp2' }), { cardShown: false })).toBe('abandon');
  });
});
