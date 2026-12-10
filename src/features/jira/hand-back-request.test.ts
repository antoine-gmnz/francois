import { describe, expect, it, vi } from 'vitest';
import { onHandBackRequest, requestHandBack } from './hand-back-request';

describe('hand back seam (JI-7 → JI-8)', () => {
  it('reaches the registered modal, and says when none is listening', () => {
    const req = { ticketId: '10042', key: 'ORB-412', sessionId: 's1' };
    expect(requestHandBack(req)).toBe(false);
    const open = vi.fn();
    const off = onHandBackRequest(open);
    expect(requestHandBack(req)).toBe(true);
    expect(open).toHaveBeenCalledWith(req);
    off();
    expect(requestHandBack(req)).toBe(false);
  });
});
