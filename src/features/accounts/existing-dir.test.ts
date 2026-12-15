// multi-account A2: "Use an existing folder" — pick a directory, then
// register it as is. The flow is pure over its two calls, so both are injected.

import { describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import type { Account } from '../../../contract/multi-account';
import { accountAddExisting } from '../../lib/api';
import { addExistingDir, existingDirNote } from './existing-dir';

const row = { id: 'x', label: 'perso@acme.io', configDir: '/Users/me/.claude-perso', existingDir: true } as Account;

describe('addExistingDir', () => {
  it('registers the picked folder and hands back the fresh list', async () => {
    const add = vi.fn().mockResolvedValue({ ok: true, data: [row] });
    const out = await addExistingDir(async () => ({ ok: true, data: { path: '/Users/me/.claude-perso' } }), add);
    expect(add).toHaveBeenCalledWith({ configDir: '/Users/me/.claude-perso' });
    expect(out).toEqual({ ok: true, data: [row] });
  });

  it('does nothing when the picker is cancelled', async () => {
    const add = vi.fn();
    expect(await addExistingDir(async () => ({ ok: true, data: null }), add)).toBeNull();
    expect(add).not.toHaveBeenCalled();
  });

  it('passes the refusal through untouched', async () => {
    const error = { code: 'INVALID_INPUT' as const, message: 'another account already uses this folder' };
    const add = vi.fn().mockResolvedValue({ ok: false, error });
    const out = await addExistingDir(async () => ({ ok: true, data: { path: '/a' } }), add);
    expect(out).toEqual({ ok: false, error });
  });

  it('surfaces a picker failure without registering', async () => {
    const error = { code: 'INTERNAL' as const, message: 'no dialog' };
    const add = vi.fn();
    expect(await addExistingDir(async () => ({ ok: false, error }), add)).toEqual({ ok: false, error });
    expect(add).not.toHaveBeenCalled();
  });
});

describe('existingDirNote', () => {
  it('names the folder only for an account that uses the user’s own', () => {
    expect(existingDirNote(row)).toBe('Your folder /Users/me/.claude-perso — never seeded nor deleted');
    expect(existingDirNote({ ...row, existingDir: undefined })).toBeNull();
  });
});

describe('accountAddExisting', () => {
  it('sends account_add_existing with the folder', async () => {
    invokeMock.mockResolvedValueOnce({ ok: true, data: [] });
    await accountAddExisting({ configDir: '/Users/me/.claude-perso' });
    expect(invokeMock).toHaveBeenCalledWith('account_add_existing', { configDir: '/Users/me/.claude-perso' });
  });
});
