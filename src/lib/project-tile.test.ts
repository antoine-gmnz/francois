import { describe, expect, it } from 'vitest';
import { PROJECT_HUES, projectHue, projectMonogram } from './project-tile';

describe('projectHue', () => {
  // Pinned values: a project must keep its colour across releases and machines, so a change to the
  // hash or to the hue order has to fail here.
  it('is pinned per id', () => {
    expect(['p-orbit', 'p-ledger', 'p-infra', '5aef62b5-2795-4f79-b79e-71df3472eebd'].map(projectHue)).toEqual(['purple', 'blue', 'clay', 'clay']);
  });

  it('reaches every hue', () => {
    const seen = new Set(Array.from({ length: 200 }, (_, i) => projectHue(`project-${i}`)));
    expect([...seen].sort()).toEqual([...PROJECT_HUES].sort());
  });
});

describe('projectMonogram', () => {
  it('takes the first two letters, lowercased', () => {
    expect(projectMonogram('orbit')).toBe('or');
    expect(projectMonogram('Docs Site')).toBe('do');
  });

  it('skips punctuation and keeps digits and accents', () => {
    expect(projectMonogram('.dotfiles')).toBe('do');
    expect(projectMonogram('a-b')).toBe('ab');
    expect(projectMonogram('3D')).toBe('3d');
    expect(projectMonogram('Été')).toBe('ét');
  });

  it('never returns an empty tile', () => {
    expect(projectMonogram('')).toBe('··');
    expect(projectMonogram('--')).toBe('··');
    expect(projectMonogram('x')).toBe('x');
  });
});
