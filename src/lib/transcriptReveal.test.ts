import { describe, expect, it, vi } from 'vitest';
import { onRevealRequest, requestReveal, REVEAL_HOLD_MS } from './transcriptReveal';

describe('transcript reveal bus', () => {
  it("delivers to the session's subscribers only", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = onRevealRequest('a', a);
    const offB = onRevealRequest('b', b);
    requestReveal('a', { kind: 'block', blockId: 'x' });
    expect(a).toHaveBeenCalledWith({ kind: 'block', blockId: 'x' });
    expect(b).not.toHaveBeenCalled();
    offA();
    offB();
  });

  it('holds a request made with no view mounted, latest wins, and hands it over once', () => {
    requestReveal('held', { kind: 'block', blockId: 'old' });
    requestReveal('held', { kind: 'path', path: 'src/a.ts' });
    const first = vi.fn();
    const off = onRevealRequest('held', first);
    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith({ kind: 'path', path: 'src/a.ts' });
    off();
    const second = vi.fn();
    onRevealRequest('held', second)();
    expect(second).not.toHaveBeenCalled();
  });

  it('drops a held request nobody picked up in time', () => {
    requestReveal('late', { kind: 'block', blockId: 'z' }, 1_000);
    const l = vi.fn();
    onRevealRequest('late', l, 1_000 + REVEAL_HOLD_MS + 1)();
    expect(l).not.toHaveBeenCalled();
  });

  it('stops delivering after unsubscribe (and holds again)', () => {
    const l = vi.fn();
    onRevealRequest('gone', l)();
    requestReveal('gone', { kind: 'block', blockId: 'y' });
    expect(l).not.toHaveBeenCalled();
    const next = vi.fn();
    onRevealRequest('gone', next);
    expect(next).toHaveBeenCalledWith({ kind: 'block', blockId: 'y' });
  });
});
