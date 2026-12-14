// FR-6b — the connect/disconnect wrappers bind to their snake_case commands. `jira_connect`
// takes one named argument, `input`, because the core command is `jira_connect(input)`.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ cmd: string; args: unknown }> = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve({ ok: true, data: null });
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

beforeEach(() => {
  calls.length = 0;
});

describe('jira connect / disconnect wrappers', () => {
  it('jiraConnect wraps the payload as { input }', async () => {
    const { jiraConnect } = await import('./api');
    const input = { site: 'acme', email: 'a@acme.io', token: 't' };
    await jiraConnect(input);
    expect(calls).toEqual([{ cmd: 'jira_connect', args: { input } }]);
  });

  it('names the connection it acts on', async () => {
    const api = await import('./api');
    await api.jiraTest('c1');
    await api.jiraDisconnect('c1');
    await api.jiraRemoveConnection('c1');
    await api.jiraRenameConnection({ connectionId: 'c1', label: 'acme' });
    expect(calls).toEqual([
      { cmd: 'jira_test', args: { connectionId: 'c1' } },
      { cmd: 'jira_disconnect', args: { connectionId: 'c1' } },
      { cmd: 'jira_remove_connection', args: { connectionId: 'c1' } },
      { cmd: 'jira_rename_connection', args: { connectionId: 'c1', label: 'acme' } },
    ]);
  });
});
