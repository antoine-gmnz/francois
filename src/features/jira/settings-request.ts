// jira-tickets FR-22 / FR-23 — **Set up Jira** and **Edit in Settings** open Settings on the
// Jira page (an App page, so the accounts flag opens it). With Settings already open, the mounted view listens and
// navigates itself; closed, the request is parked and Settings is opened —
// SettingsView takes the parked request as it resolves its first page.

import { useStore } from '../../lib/store';

type Listener = () => void;
let pending = false;
let listener: Listener | null = null;

function openSettings(): void {
  useStore.getState().setAccountsOpen(true);
}

export function requestJiraSettings(open: () => void = openSettings): void {
  if (listener) {
    listener();
    return;
  }
  pending = true;
  open();
}

/** SettingsView, while mounted: navigate to Jira on every request. */
export function onJiraSettingsRequest(fn: Listener): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

/** SettingsView, on open: true once per parked request. */
export function takeJiraSettingsRequest(): boolean {
  const was = pending;
  pending = false;
  return was;
}
