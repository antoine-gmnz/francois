// FRAN-41 (calm transcript) — who a turn's label names. Pure: ConversationView
// resolves these once per session and hands Turn primitives, so Turn's memo
// still bails on every settled turn.

import type { AccountId, AgentRuntime } from '../../../contract/common';
import type { Account } from '../../../contract/multi-account';
import { accountInitials } from '../../app/app-bar';
import { providerMarkLabel, providerOf, type ProviderKind } from '../../ui/provider-mark';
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

/** FRAN-44: who wrote a reply — the mark and the name the turn header shows. */
export interface AssistantSpeaker {
  provider: ProviderKind;
  name: string;
}

/**
 * FRAN-44: the vendor behind a session's replies, from `SessionMeta.agentRuntime`
 * and its account (an endpoint's vendor is read off its base URL — providerOf).
 * Null before the meta lands, so the header never names a guess.
 *
 * FRAN-56: `roleName` replaces the vendor's name (the Conductor reads
 * *Orchestrator · model*); the mark stays the vendor's. Empty = the vendor.
 */
export function assistantSpeaker(
  accounts: Account[],
  agentRuntime: AgentRuntime | undefined,
  accountId: AccountId | undefined,
  roleName?: string,
): AssistantSpeaker | null {
  if (agentRuntime === undefined) return null;
  const provider = providerOf(agentRuntime, findAccount(accounts, accountId));
  return { provider, name: roleName || providerMarkLabel(provider) };
}
