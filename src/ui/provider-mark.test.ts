// FRAN-48 (TC-7): which provider a session's mark names, and which of those
// marks ship an official asset. Identity (`providerOf`) is deliberately kept
// apart from asset availability (`providerMarkAsset`): a provider whose brand
// kit we cannot use still has its own monogram, never the shared generic one.
import { describe, expect, it } from 'vitest';
import type { Account } from '../../contract/multi-account';
import {
  OFFICIAL_MARKS,
  PROVIDER_KINDS,
  providerMarkAsset,
  providerMarkLabel,
  providerMonogram,
  providerOf,
} from './provider-mark';

function account(partial: Partial<Account> & Pick<Account, 'kind'>): Account {
  return {
    id: 'a1',
    label: 'acct',
    configDir: null,
    builtIn: false,
    isDefault: false,
    createdAt: 0,
    ...partial,
  };
}

function endpoint(baseUrl: string): Account {
  return account({ kind: 'openai-compatible', endpoint: { baseUrl, hasKey: true } });
}

describe('providerOf', () => {
  it('claude-code is Claude, with or without an account', () => {
    expect(providerOf('claude-code', undefined)).toBe('claude');
    expect(providerOf('claude-code', null)).toBe('claude');
    expect(providerOf('claude-code', account({ kind: 'claude-code-oauth' }))).toBe('claude');
  });

  it('codex and grok runtimes name their own CLI', () => {
    expect(providerOf('codex', account({ kind: 'codex-cli' }))).toBe('codex');
    expect(providerOf('codex', undefined)).toBe('codex');
    expect(providerOf('grok', account({ kind: 'grok-cli' }))).toBe('grok');
    expect(providerOf('grok', undefined)).toBe('grok');
  });

  it('a francois endpoint session reads its vendor off the base URL host', () => {
    expect(providerOf('francois', endpoint('https://api.openai.com/v1'))).toBe('openai');
    expect(providerOf('francois', endpoint('https://generativelanguage.googleapis.com/v1beta/openai'))).toBe('gemini');
    expect(providerOf('francois', endpoint('https://api.x.ai/v1'))).toBe('grok');
    expect(providerOf('francois', endpoint('https://api.anthropic.com/v1'))).toBe('claude');
  });

  it('host matching is case-insensitive and tolerates a port or a missing scheme', () => {
    expect(providerOf('francois', endpoint('https://API.OpenAI.com:443/v1'))).toBe('openai');
    expect(providerOf('francois', endpoint('api.openai.com/v1'))).toBe('openai');
  });

  it('an unknown or look-alike host falls back to generic', () => {
    expect(providerOf('francois', endpoint('https://openrouter.ai/api/v1'))).toBe('generic');
    expect(providerOf('francois', endpoint('http://localhost:11434/v1'))).toBe('generic');
    expect(providerOf('francois', endpoint('https://api.openai.com.evil.test/v1'))).toBe('generic');
    expect(providerOf('francois', endpoint(''))).toBe('generic');
  });

  it('a francois session without an endpoint account is generic', () => {
    expect(providerOf('francois', undefined)).toBe('generic');
    expect(providerOf('francois', account({ kind: 'openai-compatible' }))).toBe('generic');
  });

  it('claude-code pointed at a third-party endpoint account reads that host', () => {
    expect(providerOf('claude-code', endpoint('https://api.x.ai/v1'))).toBe('grok');
  });

  it('pi (retired, read-only) is generic', () => {
    expect(providerOf('pi', undefined)).toBe('generic');
    expect(providerOf('pi', account({ kind: 'pi' }))).toBe('generic');
  });
});

describe('provider mark assets', () => {
  it('every official mark resolves to a bundled svg (no network fetch)', () => {
    for (const p of OFFICIAL_MARKS) expect(providerMarkAsset(p), p).toMatch(/\.svg/);
  });

  it('providers without a usable brand kit have no asset and fall back to a monogram', () => {
    for (const p of PROVIDER_KINDS.filter((k) => !OFFICIAL_MARKS.includes(k))) {
      expect(providerMarkAsset(p), p).toBe('');
      expect(providerMonogram(p), p).toMatch(/^.$/u);
    }
  });

  it('src/assets/providers ships only the official marks (no mock stand-ins)', () => {
    const svgs = Object.keys(import.meta.glob('../assets/providers/*.svg'))
      .map((path) => path.slice(path.lastIndexOf('/') + 1))
      .sort();
    expect(svgs).toEqual([...OFFICIAL_MARKS].map((p) => `${p}.svg`).sort());
  });

  it('every provider has a human label', () => {
    for (const p of PROVIDER_KINDS) expect(providerMarkLabel(p).length, p).toBeGreaterThan(0);
  });
});
