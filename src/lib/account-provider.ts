// FRAN-56/57 — which provider an ACCOUNT's sessions run on, and which account a
// project's new sessions (an orchestrator's children included) land on. Shared
// by the accounts vault, the new-task picker and the orchestrator's fleet, so
// it lives here rather than in one feature. Pure.

import type { AccountId, AgentRuntime, ProjectDefaults } from '../../contract/common';
import { DEFAULT_ACCOUNT_ID, type Account } from '../../contract/multi-account';
import { providerOf, type ProviderKind } from '../ui/provider-mark';

/**
 * FR-4: exactly one account carries isDefault. The two fallbacks are defensive,
 * for the window before the registry hydrates and for a core that somehow
 * cleared every flag: the built-in row, then the first row, then null.
 */
export function defaultAccount(accounts: readonly Account[]): Account | null {
  return (
    accounts.find((a) => a.isDefault) ??
    accounts.find((a) => a.id === DEFAULT_ACCOUNT_ID) ??
    accounts[0] ??
    null
  );
}

/**
 * The `AgentRuntime` an account's sessions run on — the frontend mirror of the
 * core's `AgentRuntime::from_account_kind` (multi-provider-seam FR-13a).
 *
 * The one place in `src/` allowed to map a kind to a runtime, for the same
 * reason `runtimeCapability.ts` is the one place allowed to read the table: FR-23
 * forbids components branching on the runtime, not helpers deriving it. Total
 * over `AccountKind`, so a fifth kind fails to typecheck here.
 */
export function accountRuntime(account: Account): AgentRuntime {
  switch (account.kind) {
    case 'claude-code-oauth':
      return 'claude-code';
    case 'openai-compatible':
      return 'francois';
    case 'codex-cli':
      return 'codex';
    case 'grok-cli':
      return 'grok';
    case 'pi':
      return 'pi';
  }
}

/**
 * The account a project's new session is created on: the project's own default
 * when it still resolves, else the global default — the same resolution the
 * core applies to an orchestrator's children (orchestrator_gate.rs).
 */
export function projectDefaultAccount(accounts: readonly Account[], projectAccountId: AccountId | undefined): Account | null {
  return (projectAccountId ? accounts.find((a) => a.id === projectAccountId) : undefined) ?? defaultAccount(accounts);
}

/** The provider an account's sessions run on — what a picker or a planned step marks. */
export function accountProvider(account: Account): ProviderKind {
  return providerOf(accountRuntime(account), account);
}

/**
 * FRAN-56: the provider a PLANNED orchestrator step will run on — its project's
 * default account (the core spawns children there), Claude before the registry
 * hydrates. Once the child exists, mark it with `sessionProvider` instead.
 */
export function plannedStepProvider(
  projects: readonly { id: string; defaults: Pick<ProjectDefaults, 'accountId'> }[],
  accounts: readonly Account[],
  projectId: string,
): ProviderKind {
  const project = projects.find((p) => p.id === projectId);
  const account = projectDefaultAccount(accounts, project?.defaults.accountId);
  return account ? accountProvider(account) : 'claude';
}
