import { describe, expect, it } from 'vitest';
import type { Account } from '../../contract/multi-account';
import { accountProvider, plannedStepProvider, projectDefaultAccount } from './account-provider';

function account(over: Partial<Account> & { id: string }): Account {
  return { label: over.id, configDir: null, builtIn: false, isDefault: false, createdAt: 0, kind: 'claude-code-oauth', ...over };
}

describe('accountProvider (FRAN-57)', () => {
  it('names the vendor a new session on this account would run on', () => {
    expect(accountProvider(account({ id: 'c' }))).toBe('claude');
    expect(accountProvider(account({ id: 'x', kind: 'codex-cli' }))).toBe('codex');
    expect(accountProvider(account({ id: 'g', kind: 'grok-cli' }))).toBe('grok');
    expect(
      accountProvider(account({ id: 'e', kind: 'openai-compatible', endpoint: { baseUrl: 'https://api.openai.com/v1', hasKey: true } })),
    ).toBe('openai');
  });
});

describe('projectDefaultAccount (FRAN-56)', () => {
  const accounts = [account({ id: 'c', isDefault: true }), account({ id: 'x', kind: 'codex-cli' })];

  it("is the project's own default account when it still resolves", () => {
    expect(projectDefaultAccount(accounts, 'x')?.id).toBe('x');
  });

  it('falls back to the global default for none or a removed one', () => {
    expect(projectDefaultAccount(accounts, undefined)?.id).toBe('c');
    expect(projectDefaultAccount(accounts, 'gone')?.id).toBe('c');
  });

  it('is null before the registry hydrates', () => {
    expect(projectDefaultAccount([], 'x')).toBeNull();
  });
});

describe('plannedStepProvider (FRAN-56)', () => {
  const accounts = [account({ id: 'c', isDefault: true }), account({ id: 'x', kind: 'codex-cli' })];
  const projects = [
    { id: 'p1', defaults: { accountId: 'x' } },
    { id: 'p2', defaults: {} },
  ];

  it("marks a planned step with its project's default account's provider", () => {
    expect(plannedStepProvider(projects, accounts, 'p1')).toBe('codex');
    expect(plannedStepProvider(projects, accounts, 'p2')).toBe('claude');
  });

  it('is Claude for an unknown project or an empty registry', () => {
    expect(plannedStepProvider(projects, accounts, 'gone')).toBe('claude');
    expect(plannedStepProvider(projects, [], 'p1')).toBe('claude');
  });
});
