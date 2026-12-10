import { describe, expect, it } from 'vitest';
import type { Account } from '../../../contract/multi-account';
import { userTurnInitials } from './turn-speaker';

const account = (over: Partial<Account>): Account => ({ id: 'a1', label: '', ...over }) as Account;

describe('userTurnInitials (FRAN-43)', () => {
  it("states the session account's initials, the same two letters as the app bar avatar", () => {
    expect(userTurnInitials([account({ id: 'a1', label: 'Antoine Gimenez' })], 'a1')).toBe('AG');
  });

  it('falls back to the email when the account has no label', () => {
    expect(userTurnInitials([account({ id: 'a1', label: ' ', email: 'gnz.antoine@gmail.com' })], 'a1')).toBe('GA');
  });

  it('is empty — no avatar — when the account is unknown or the meta has not landed', () => {
    expect(userTurnInitials([account({ id: 'a1', label: 'Work' })], 'missing')).toBe('');
    expect(userTurnInitials([], undefined)).toBe('');
  });
});
