// FRAN-41 (calm transcript) — who a turn's label names. Pure: ConversationView
// resolves these once per session and hands Turn primitives, so Turn's memo
// still bails on every settled turn.

import type { AccountId } from '../../../contract/common';
import type { Account } from '../../../contract/multi-account';
import { accountInitials } from '../../app/app-bar';
import { accountDisplayLabel, findAccount } from '../accounts/accounts';

/**
 * FRAN-43: the two letters in the prompt's 18px avatar — the session account's,
 * derived exactly as the app bar's avatar is. Empty (the avatar is not drawn)
 * when the account cannot be resolved, rather than a `?` disc.
 */
export function userTurnInitials(accounts: Account[], accountId: AccountId | undefined): string {
  const account = findAccount(accounts, accountId);
  return account === null ? '' : accountInitials(accountDisplayLabel(account));
}
