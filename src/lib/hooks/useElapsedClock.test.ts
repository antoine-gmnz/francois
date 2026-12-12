import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinElapsedClock, startElapsedClock } from './useElapsedClock';

describe('startElapsedClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not schedule anything when inactive', () => {
    const onTick = vi.fn();
    const cleanup = startElapsedClock(false, 1000, onTick);
    expect(cleanup).toBeUndefined();
    vi.advanceTimersByTime(5000);
    expect(onTick).not.toHaveBeenCalled();
  });

  it('ticks once per intervalMs while active', () => {
    const onTick = vi.fn();
    startElapsedClock(true, 1000, onTick);
    vi.advanceTimersByTime(3500);
    expect(onTick).toHaveBeenCalledTimes(3);
  });

  it('honors a custom interval (e.g. OverviewView\'s 30s cadence)', () => {
    const onTick = vi.fn();
    startElapsedClock(true, 30_000, onTick);
    vi.advanceTimersByTime(29_999);
    expect(onTick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  it('the returned cleanup stops further ticks', () => {
    const onTick = vi.fn();
    const cleanup = startElapsedClock(true, 1000, onTick);
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(1);
    cleanup?.();
    vi.advanceTimersByTime(5000);
    expect(onTick).toHaveBeenCalledTimes(1);
  });
});

describe('joinElapsedClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs one timer per cadence, however many listen', () => {
    const ticks = [vi.fn(), vi.fn(), vi.fn()];
    const leave = [joinElapsedClock(true, 1000, ticks[0]), joinElapsedClock(true, 1000, ticks[1]), joinElapsedClock(true, 30_000, ticks[2])];
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(3000);
    expect(ticks.map((t) => t.mock.calls.length)).toEqual([3, 3, 0]);
    leave.forEach((stop) => stop?.());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps ticking for those who stay, and starts again after the last one left', () => {
    const stays = vi.fn();
    const leaves = vi.fn();
    const stop = joinElapsedClock(true, 1000, stays);
    joinElapsedClock(true, 1000, leaves)?.();
    vi.advanceTimersByTime(1000);
    expect([stays.mock.calls.length, leaves.mock.calls.length]).toEqual([1, 0]);
    stop?.();
    const back = joinElapsedClock(true, 1000, leaves);
    vi.advanceTimersByTime(1000);
    expect(leaves).toHaveBeenCalledTimes(1);
    back?.();
  });

  it('does not schedule anything when inactive', () => {
    expect(joinElapsedClock(false, 1000, vi.fn())).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
