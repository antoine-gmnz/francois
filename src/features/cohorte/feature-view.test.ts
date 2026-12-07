import { describe, expect, it } from 'vitest';
import { cardKey, driveTail, phaseStrip } from './feature-view';

describe('phaseStrip', () => {
  it('marks earlier phases done, the current one live, later ones todo', () => {
    const { steps, terminal } = phaseStrip('autopilot');
    expect(terminal).toBeNull();
    expect(steps.find((s) => s.id === 'framing')?.state).toBe('done');
    expect(steps.find((s) => s.id === 'autopilot')?.state).toBe('live');
    expect(steps.find((s) => s.id === 'pr')?.state).toBe('todo');
  });

  it('completes the whole strip at done and keeps unknown phases quiet', () => {
    expect(phaseStrip('done').steps.every((s) => s.state === 'done')).toBe(true);
    expect(phaseStrip('mystery').steps.every((s) => s.state === 'todo')).toBe(true);
  });

  it('flags a failed or abandoned feature', () => {
    expect(phaseStrip('failed').terminal).toBe('failed');
    expect(phaseStrip('abandoned').terminal).toBe('abandoned');
  });
});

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
