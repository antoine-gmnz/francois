import { afterEach, describe, expect, it } from 'vitest';
import { closeHandBack, requestHandBack, useHandBackRequest } from './hand-back-request';

describe('hand-back request (JI-7 → JI-8)', () => {
  afterEach(() => closeHandBack());

  it("opens the modal for the requesting session — the Ticket tab's footer reaches it", () => {
    expect(useHandBackRequest.getState().sessionId).toBeNull();
    requestHandBack({ ticketId: '10042', key: 'ORB-412', sessionId: 's1' });
    expect(useHandBackRequest.getState().sessionId).toBe('s1');
  });

  it('a later request replaces the open one, and close clears it', () => {
    requestHandBack({ ticketId: '10042', key: 'ORB-412', sessionId: 's1' });
    requestHandBack({ ticketId: '10043', key: 'ORB-413', sessionId: 's2' });
    expect(useHandBackRequest.getState().sessionId).toBe('s2');
    closeHandBack();
    expect(useHandBackRequest.getState().sessionId).toBeNull();
  });
});
