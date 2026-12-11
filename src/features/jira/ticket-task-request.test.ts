import { describe, expect, it, vi } from 'vitest';
import { requestTicketTask, takeTicketTaskRequest } from './ticket-task-request';

describe('open New task on a ticket (FR-21 / FR-25)', () => {
  it('parks the request with its key and opens the modal, taken once', () => {
    const open = vi.fn();
    requestTicketTask('ORB-412', open);
    expect(open).toHaveBeenCalledOnce();
    expect(takeTicketTaskRequest()).toEqual({ key: 'ORB-412' });
    expect(takeTicketTaskRequest()).toBeNull();
  });
  it('without a key opens the list alone', () => {
    requestTicketTask(undefined, () => {});
    expect(takeTicketTaskRequest()).toEqual({});
  });
});
