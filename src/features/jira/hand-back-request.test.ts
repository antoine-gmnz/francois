import { describe, expect, it, vi } from 'vitest';
import { closeHandBack, onHandBackRequest, openHandBack, requestHandBack, useHandBackRequest } from './hand-back-request';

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

describe('hand-back request', () => {
  it('opens the modal for one session and closes it', () => {
    expect(useHandBackRequest.getState().sessionId).toBeNull();
    openHandBack('s1');
    expect(useHandBackRequest.getState().sessionId).toBe('s1');
    openHandBack('s2');
    expect(useHandBackRequest.getState().sessionId).toBe('s2');
    closeHandBack();
    expect(useHandBackRequest.getState().sessionId).toBeNull();
  });
});
