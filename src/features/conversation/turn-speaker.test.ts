import { describe, expect, it } from 'vitest';
import type { Account } from '../../../contract/multi-account';
import { assistantSpeaker, userTurnInitials } from './turn-speaker';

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

describe('assistantSpeaker (FRAN-44)', () => {
  it('names the vendor a session runs on, from its runtime', () => {
    expect(assistantSpeaker([], 'claude-code', 'a1')).toEqual({ provider: 'claude', name: 'Claude' });
    expect(assistantSpeaker([], 'codex', 'a1')).toEqual({ provider: 'codex', name: 'Codex' });
    expect(assistantSpeaker([], 'grok', 'a1')).toEqual({ provider: 'grok', name: 'Grok' });
  });

  it("reads an endpoint session's vendor off its account's base URL", () => {
    const endpoint = account({ id: 'e1', label: 'Work', endpoint: { baseUrl: 'https://api.openai.com/v1' } } as Partial<Account>);
    expect(assistantSpeaker([endpoint], 'francois', 'e1')).toEqual({ provider: 'openai', name: 'OpenAI' });
  });

  it('is null until the session meta has landed', () => {
    expect(assistantSpeaker([], undefined, undefined)).toBeNull();
    expect(assistantSpeaker([], undefined, undefined, 'Orchestrator')).toBeNull();
  });

  it('takes a role name in place of the vendor, keeping the vendor mark (FRAN-56)', () => {
    expect(assistantSpeaker([], 'claude-code', 'a1', 'Orchestrator')).toEqual({ provider: 'claude', name: 'Orchestrator' });
    expect(assistantSpeaker([], 'claude-code', 'a1', '')).toEqual({ provider: 'claude', name: 'Claude' });
  });
});
