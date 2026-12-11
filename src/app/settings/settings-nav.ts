// The Settings view's routing (redesign "Graphite & Signal", Settings 21–23).
//
// Settings replaced three modals, and every entry point in the app still raises
// one of their store flags — the gear and ⌘K raise `projectsOpen`, the avatar,
// the account chip and ⌘K raise `accountsOpen`. Rather than rewire every caller,
// the flags stay the source of truth for "Settings is open, and on which half":
//
//   projectsOpen → a PROJECT page (General, MCP servers, Cohorte — the sub-page is local)
//   accountsOpen → an APP page (Accounts, Jira, Appearance — the sub-page is local)
//
// Keeping a flag up while Settings is open is also what keeps the app-wide
// single-letter shortcuts suppressed (useAppShortcuts / useSidebarKeyboard /
// useShellShortcuts all read them). Navigating sets exactly one flag
// (`flagsForPage`); a flag raised from elsewhere while open is a new request
// and wins (`resolveSettingsPage`).

export type SettingsPage = 'general' | 'mcp' | 'cohorte' | 'accounts' | 'jira' | 'appearance';

export interface SettingsFlags {
  projectsOpen: boolean;
  accountsOpen: boolean;
}

export function isSettingsOpen(flags: SettingsFlags): boolean {
  return flags.projectsOpen || flags.accountsOpen;
}

export function isProjectPage(page: SettingsPage | null): boolean {
  return page === 'general' || page === 'mcp' || page === 'cohorte';
}

/** The App half: pages owned by the accounts flag (jira-tickets FR-6 adds Jira, FRAN-62 Appearance, beside Accounts). */
export function isAppPage(page: SettingsPage | null): boolean {
  return page === 'accounts' || page === 'jira' || page === 'appearance';
}

/** Which page shows after the flags moved from `prev` to `next`. */
export function resolveSettingsPage(prev: SettingsFlags, next: SettingsFlags, current: SettingsPage | null): SettingsPage | null {
  if (next.accountsOpen && !prev.accountsOpen) return 'accounts';
  if (next.projectsOpen && !prev.projectsOpen) return 'general';
  if (!isSettingsOpen(next)) return null;
  if (isAppPage(current) && next.accountsOpen) return current;
  if (isProjectPage(current) && next.projectsOpen) return current;
  return next.accountsOpen ? 'accounts' : 'general';
}

/** The flags that mean "on this page": exactly one is set. */
export function flagsForPage(page: SettingsPage): SettingsFlags {
  return isAppPage(page) ? { projectsOpen: false, accountsOpen: true } : { projectsOpen: true, accountsOpen: false };
}
