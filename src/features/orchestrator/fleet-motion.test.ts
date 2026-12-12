// FRAN-91 — which steps just changed, and what the keyboard does in the Fleet.

import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { FleetStep } from '../../../contract/orchestrator';
import { fleetCards } from '../../lib/fleet-cards';
import { nextStop } from './fleet-keys';
import { createFleetMotion, FLEET_MOTION_MS, fleetMotionOf, recordFleetMotion } from './fleet-motion';
import { child, fleet, step } from './fleet.testutil';

const cards = (state: FleetStep['state'], status: SessionMeta['status'] | null = 'running') =>
  fleetCards(fleet([step(1, 'a', state, { sessionId: 'c1' })]), status ? [child('c1', status)] : []);

describe('what just changed', () => {
  const after = (...reads: ReturnType<typeof cards>[]) => {
    const ledger = createFleetMotion();
    reads.forEach((r, i) => recordFleetMotion(ledger, r, 1000 + i));
    return fleetMotionOf(ledger, 'r1:1', 1000 + reads.length);
  };

  it('starts to wait, finishes, starts', () => {
    expect(after(cards('active'), cards('active', 'awaiting_approval'))).toBe('attention');
    expect(after(cards('active'), cards('done', 'idle'))).toBe('done');
    expect(after(cards('queued', null), cards('active'))).toBe('start');
  });

  it('a finished step that asks again starts to wait; one that was answered does not finish again', () => {
    expect(after(cards('done', 'idle'), cards('done', 'awaiting_input'))).toBe('attention');
    expect(after(cards('done', 'awaiting_input'), cards('done', 'running'))).toBeNull();
  });

  it('says nothing of the first read, of an unchanged step, or of a session that only just loaded', () => {
    expect(after(cards('active', 'awaiting_approval'))).toBeNull();
    expect(after(cards('active'), cards('active'))).toBeNull();
    expect(after(cards('active', null), cards('active', 'awaiting_approval'))).toBeNull();
  });

  it('keeps the newest change only, and forgets it once played', () => {
    expect(after(cards('queued', null), cards('active'), cards('done', 'idle'))).toBe('done');
    const ledger = createFleetMotion();
    recordFleetMotion(ledger, cards('active'), 0);
    recordFleetMotion(ledger, cards('done', 'idle'), 10);
    expect(fleetMotionOf(ledger, 'r1:1', 10 + FLEET_MOTION_MS)).toBeNull();
  });
});

describe('the arrows', () => {
  it('go one by one and stop at the ends', () => {
    expect(nextStop('ArrowDown', 1, 4)).toBe(2);
    expect(nextStop('ArrowRight', 1, 4)).toBe(2);
    expect(nextStop('ArrowUp', 1, 4)).toBe(0);
    expect(nextStop('ArrowLeft', 0, 4)).toBe(0);
    expect(nextStop('ArrowDown', 3, 4)).toBe(3);
    expect(nextStop('Home', 2, 4)).toBe(0);
    expect(nextStop('End', 2, 4)).toBe(3);
  });

  it('are the only keys it takes', () => {
    expect(nextStop('a', 1, 4)).toBeNull();
    expect(nextStop('ArrowDown', -1, 4)).toBeNull();
  });
});
