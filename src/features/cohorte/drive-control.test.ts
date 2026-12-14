// cohorte-drive-control — which drive controls a running feature offers, as pure data.

import { describe, expect, it } from 'vitest';
import { featureState } from './cohorte.testutil';
import { CANCEL_ARM_MS, CANCEL_REQUESTED_NOTICE, cancelLabel, clickOutcome, controlView, PAUSE_REQUESTED_NOTICE, pendingControl, showsControls } from './drive-control';

const running = (controls: boolean | 'absent' = true, waiting: Parameters<typeof featureState>[0] = { code: 'none', word: 'autopilot' }, phase = 'autopilot') =>
  featureState(waiting, { phase }, controls === 'absent' ? {} : { controls });

describe('showsControls', () => {
  it('shows on a running autopilot when the CLI has drive controls (cohorte 4.3)', () => {
    expect(showsControls(running(true))).toBe(true);
  });

  it('is hidden when the CLI has none (controls false or absent)', () => {
    expect(showsControls(running(false))).toBe(false);
    expect(showsControls(running('absent'))).toBe(false);
    expect(controlView(running(false), { pending: null, cancelArmed: false })).toBeNull();
  });

  it('is hidden outside the autopilot phase or while something waits', () => {
    expect(showsControls(running(true, { code: 'none', word: 'framing' }, 'framing'))).toBe(false);
    expect(showsControls(running(true, { code: 'checkpoint', word: 'cp2' }, 'cp2'))).toBe(false);
    expect(showsControls(running(true, { code: 'elsewhere', word: 'elsewhere' }))).toBe(false);
    expect(showsControls(running(true, { code: 'question', word: 'question' }))).toBe(false);
  });
});

describe('controlView', () => {
  it('offers Pause (secondary) and Cancel… (danger) on a running drive', () => {
    const v = controlView(running(), { pending: null, cancelArmed: false });
    expect(v?.buttons.map((b) => [b.op, b.label, b.tier])).toEqual([
      ['pause', 'Pause', 'secondary'],
      ['cancel', 'Cancel…', 'danger'],
    ]);
    expect(v?.notice).toBeNull();
  });

  it('an armed cancel reads "Stop the stage now" and runs on the next click', () => {
    const idle = controlView(running(), { pending: null, cancelArmed: false })!;
    const armed = controlView(running(), { pending: null, cancelArmed: true })!;
    expect(idle.buttons.find((b) => b.op === 'cancel')).toMatchObject({ label: 'Cancel…', armed: false });
    expect(armed.buttons.find((b) => b.op === 'cancel')).toMatchObject({ label: 'Stop the stage now', armed: true });
    expect(cancelLabel(false)).toBe('Cancel…');
    expect(CANCEL_ARM_MS).toBe(5000);
  });

  it('the first Cancel click only arms it; Pause and Resume run at once', () => {
    const idle = controlView(running(), { pending: null, cancelArmed: false })!;
    const armed = controlView(running(), { pending: null, cancelArmed: true })!;
    const pending = controlView(running(), { pending: 'pause', cancelArmed: false })!;
    expect(clickOutcome(idle.buttons.find((b) => b.op === 'cancel')!)).toBe('arm');
    expect(clickOutcome(armed.buttons.find((b) => b.op === 'cancel')!)).toBe('run');
    expect(clickOutcome(idle.buttons.find((b) => b.op === 'pause')!)).toBe('run');
    expect(clickOutcome(pending.buttons.find((b) => b.op === 'resume')!)).toBe('run');
  });

  it('a pending pause replaces Pause with Resume and says what happens', () => {
    const v = controlView(running(), { pending: 'pause', cancelArmed: false })!;
    expect(v.notice).toBe(PAUSE_REQUESTED_NOTICE);
    expect(v.notice).toBe('Pause requested — the autopilot stops at CP2 when this stage ends');
    expect(v.buttons.map((b) => b.op)).toEqual(['resume', 'cancel']);
    expect(v.buttons[0]).toMatchObject({ label: 'Resume', tier: 'secondary' });
  });
});

describe('pendingControl — the status document first, the reply memory only as a fallback', () => {
  const pause = { action: 'pause', at: '2026-12-07T17:06:42.345Z', by: 'cli' } as const;
  const withControl = (control: unknown) => ({ ...running(), ...(control === 'absent' ? {} : { control }) }) as ReturnType<typeof running>;

  it('the document\'s `control` wins, whatever the memory says', () => {
    expect(pendingControl(withControl(pause), false)).toBe('pause');
    expect(pendingControl(withControl({ ...pause, action: 'cancel' }), false)).toBe('cancel');
    // a pause withdrawn from another window: the document says null → no stale "Pause requested"
    expect(pendingControl(withControl(null), true)).toBeNull();
  });

  it('without a `control` key (older 4.3 builds), the reply memory is used', () => {
    expect(pendingControl(withControl('absent'), true)).toBe('pause');
    expect(pendingControl(withControl('absent'), false)).toBeNull();
  });

  it('a pending cancel says so and offers nothing more', () => {
    const v = controlView(running(), { pending: 'cancel', cancelArmed: false })!;
    expect(v.notice).toBe(CANCEL_REQUESTED_NOTICE);
    expect(v.buttons).toEqual([]);
  });
});
