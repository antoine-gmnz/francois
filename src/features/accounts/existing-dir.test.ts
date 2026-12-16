// multi-account A2: "Use existing folder" — the pure helpers and the wrappers.

import { describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import type { Account } from '../../../contract/multi-account';
import { accountAddExisting, accountFindExisting, accountPickExisting } from '../../lib/api';
import { existingDirChoice, existingDirNote, existingDirPath } from './existing-dir';

const row = { id: 'x', label: 'perso@acme.io · .claude-perso', configDir: '/Users/me/.claude-perso', existingDir: true } as Account;

describe('existingDirPath', () => {
  it('trims, and is null while blank', () => {
    expect(existingDirPath('  ~/.claude-perso ')).toBe('~/.claude-perso');
    expect(existingDirPath('   ')).toBeNull();
  });
});

describe('existingDirChoice', () => {
  it('shows the email and the folder, home abbreviated to ~', () => {
    const found = { configDir: '/Users/me/.claude-perso', email: 'perso@acme.io' };
    expect(existingDirChoice(found, '/Users/me')).toBe('perso@acme.io — ~/.claude-perso');
    expect(existingDirChoice(found, null)).toBe('perso@acme.io — /Users/me/.claude-perso');
    expect(existingDirChoice(found, '/Users/m')).toBe('perso@acme.io — /Users/me/.claude-perso');
  });
});

describe('existingDirNote', () => {
  it('names the folder only for an account that uses the user’s own', () => {
    expect(existingDirNote(row)).toBe('Your folder /Users/me/.claude-perso — never seeded nor deleted');
    expect(existingDirNote({ ...row, existingDir: undefined })).toBeNull();
  });
});

describe('wrappers', () => {
  it('send account_add_existing, account_find_existing and account_pick_existing', async () => {
    invokeMock.mockResolvedValue({ ok: true, data: [] });
    await accountAddExisting({ configDir: '~/.claude-perso' });
    expect(invokeMock).toHaveBeenCalledWith('account_add_existing', { configDir: '~/.claude-perso' });
    await accountFindExisting();
    expect(invokeMock).toHaveBeenCalledWith('account_find_existing', undefined);
    await accountPickExisting();
    expect(invokeMock).toHaveBeenCalledWith('account_pick_existing', undefined);
  });
});
