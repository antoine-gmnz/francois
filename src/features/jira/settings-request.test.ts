import { describe, expect, it, vi } from 'vitest';
import { onJiraSettingsRequest, requestJiraSettings, takeJiraSettingsRequest } from './settings-request';

describe('Set up Jira (jira-tickets FR-22)', () => {
  it('parks the request and opens Settings when it is closed', () => {
    const open = vi.fn();
    requestJiraSettings(null, open);
    expect(open).toHaveBeenCalledOnce();
    expect(takeJiraSettingsRequest()).toBe(true);
    expect(takeJiraSettingsRequest()).toBe(false);
  });

  it('navigates the open Settings view directly', () => {
    const open = vi.fn();
    const go = vi.fn();
    const off = onJiraSettingsRequest(go);
    requestJiraSettings(null, open);
    expect(go).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(takeJiraSettingsRequest()).toBe(false);
    off();
    requestJiraSettings(null, open);
    expect(open).toHaveBeenCalledOnce();
    takeJiraSettingsRequest();
  });
});
