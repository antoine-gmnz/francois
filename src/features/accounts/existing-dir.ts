// multi-account A2: "Use existing folder" for a Claude Code account. The
// folder comes from the auto-found list, a pasted path (`~` accepted) or the
// dialog, and is registered as is: no login PTY, no seed from ~/.claude. The
// core checks it (signed-in .claude.json, not ~/.claude, not already used).

import type { Account, ExistingDirFound } from '../../../contract/multi-account';

/** The path the Add button sends, or null while the field is blank. */
export function existingDirPath(raw: string): string | null {
  const path = raw.trim();
  return path === '' ? null : path;
}

/** One auto-found folder, as its choice reads: `perso@acme.io — ~/.claude-perso`. */
export function existingDirChoice(found: ExistingDirFound, home: string | null): string {
  const path = home && found.configDir.startsWith(`${home}/`) ? `~${found.configDir.slice(home.length)}` : found.configDir;
  return `${found.email} — ${path}`;
}

/** The line a card shows for an account on the user's own folder (multi-account A2). */
export function existingDirNote(account: Account): string | null {
  if (!account.existingDir || !account.configDir) return null;
  return `Your folder ${account.configDir} — never seeded nor deleted`;
}
