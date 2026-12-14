import { describe, expect, it, vi } from 'vitest';
import { requestTicketTask, takeTicketTaskRequest } from './ticket-task-request';

describe('open New task on a ticket (FR-21 / FR-25)', () => {
  it('parks the request with its ticket and opens the modal, taken once', () => {
    const open = vi.fn();
    const ticket = { id: '10042', key: 'ORB-412', site: 'acme.atlassian.net' };
    requestTicketTask(ticket, open);
    expect(open).toHaveBeenCalledOnce();
    expect(takeTicketTaskRequest()).toEqual({ ticket });
    expect(takeTicketTaskRequest()).toBeNull();
  });
  it('without a ticket, or with one whose site is unknown, opens the list alone', () => {
    requestTicketTask(undefined, () => {});
    expect(takeTicketTaskRequest()).toEqual({});
    requestTicketTask({ id: '10042', key: 'ORB-412' }, () => {});
    expect(takeTicketTaskRequest()).toEqual({});
  });
});
