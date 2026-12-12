import { describe, expect, it } from 'vitest';
import { cardKey, driveTail } from './feature-view';

describe('driveTail', () => {
  it('keeps the last 20 lines and tolerates no drive', () => {
    const tail = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const lines = driveTail({ pid: 1, log: 'x', running: true, tail });
    expect(lines).toHaveLength(20);
    expect(lines[19]).toBe('l29');
    expect(driveTail(null)).toEqual([]);
  });
});

describe('cardKey', () => {
  it('Enter runs the primary action and Esc blurs, only on the card itself', () => {
    expect(cardKey('Enter', { targetIsCard: true, repeat: false })).toBe('primary');
    expect(cardKey('Escape', { targetIsCard: true, repeat: false })).toBe('blur');
    expect(cardKey('Enter', { targetIsCard: false, repeat: false })).toBeNull();
    expect(cardKey('Enter', { targetIsCard: true, repeat: true })).toBeNull();
    expect(cardKey('a', { targetIsCard: true, repeat: false })).toBeNull();
  });
});
