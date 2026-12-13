// jira-multi-account FR-13. The same vectors as src-tauri/src/jira/identity.rs — the core writes the
// records under this key, so the two must agree.
import { describe, expect, it } from 'vitest';
import { identityOf, identityUid, refUid, ticketUid } from './ticket-uid';

describe('ticketUid', () => {
  it.each([
    ['acme.atlassian.net', '10086', 'acme.atlassian.net/10086'],
    ['client-b.atlassian.net', '10086', 'client-b.atlassian.net/10086'],
    ['jira.example.com', '7', 'jira.example.com/7'],
    ['', '10086', '10086'],
    [undefined, '10086', '10086'],
  ])('%s + %s', (site, id, uid) => {
    expect(ticketUid(site, id)).toBe(uid);
    expect(refUid({ site, id })).toBe(uid);
    expect(identityUid(identityOf({ site, id }))).toBe(uid);
  });
});
