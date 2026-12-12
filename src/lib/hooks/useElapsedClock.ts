// Shared "tick once a second while running" clock (REFACTOR.md audit: the same
// setInterval-gated-by-a-condition effect appeared 4 times — App.tsx (active
// session running + SESSION tab focused), AgentsPanel (any agent running),
// AgentView (this agent running), and OverviewView (relative-time aging, but
// unconditional and on a 30s cadence rather than gated-1s).
//
// `startElapsedClock` is the pure, framework-free half — it owns the "only
// schedule while `active`" decision and is what's actually under test here (a
// real `setInterval`/`clearInterval` pair, exercised with fake timers); the hook
// is a thin `useEffect`/`useState` wrapper.
//
// OverviewView's cadence differs (30_000ms, and it never gates on a condition —
// it always ticks while mounted) but both are just parameters of the same shape:
// `useElapsedClock(true, 30_000)`, ignoring the returned value exactly as its
// current `const [, setTick] = useState(0)` ignores its own counter — the return
// value only exists to force a re-render on each tick.

import { useEffect, useState } from 'react';

/**
 * Starts a `setInterval(onTick, intervalMs)` iff `active`, returning its
 * cleanup — or `undefined` (nothing to clean up) when `active` is false.
 */
export function startElapsedClock(active: boolean, intervalMs: number, onTick: () => void): (() => void) | undefined {
  if (!active) return undefined;
  const id = setInterval(onTick, intervalMs);
  return () => clearInterval(id);
}

// One interval per cadence, whoever listens: a view that ticks beside another adds no timer, and
// figures that count the same second change together.
const shared = new Map<number, { listeners: Set<() => void>; stop: (() => void) | undefined }>();

/** `startElapsedClock`, on the interval every other listener of that cadence already uses. */
export function joinElapsedClock(active: boolean, intervalMs: number, onTick: () => void): (() => void) | undefined {
  if (!active) return undefined;
  let clock = shared.get(intervalMs);
  if (!clock) {
    const listeners = new Set<() => void>();
    clock = { listeners, stop: startElapsedClock(true, intervalMs, () => listeners.forEach((tick) => tick())) };
    shared.set(intervalMs, clock);
  }
  const { listeners, stop } = clock;
  const listener = () => onTick();
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    stop?.();
    shared.delete(intervalMs);
  };
}

/**
 * Returns `Date.now()`, refreshed every `intervalMs` (default 1000) while
 * `active` is true; frozen (no re-renders) while `active` is false. Consumers
 * that only need a render trigger — not the value itself, e.g. OverviewView's
 * relative-time aging — can call this and ignore the return.
 */
export function useElapsedClock(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => joinElapsedClock(active, intervalMs, () => setNow(Date.now())), [active, intervalMs]);
  return now;
}
