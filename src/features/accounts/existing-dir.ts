// multi-account A2: "Use an existing folder" for a Claude Code
// account. Pick a directory, then register it as is: no login PTY, no seed
// from ~/.claude. The core checks the folder (signed-in .claude.json, not the
// Default account's, not already used) and answers with the fresh list.

import type { Result } from '../../../contract/common';
import type { Account, AccountAddExistingPayload } from '../../../contract/multi-account';
import type { PickDirectoryData } from '../../../contract/sessions-sidebar';

/** `null` when the picker was cancelled; otherwise the core's answer. */
export async function addExistingDir(
  pick: () => Promise<Result<PickDirectoryData>>,
  add: (payload: AccountAddExistingPayload) => Promise<Result<Account[]>>,
): Promise<Result<Account[]> | null> {
  const picked = await pick();
  if (!picked.ok) return picked;
  if (picked.data === null) return null;
  return add({ configDir: picked.data.path });
}

/** The line a card shows for an account on the user's own folder (multi-account A2). */
export function existingDirNote(account: Account): string | null {
  if (!account.existingDir || !account.configDir) return null;
  return `Your folder ${account.configDir} — never seeded nor deleted`;
}
