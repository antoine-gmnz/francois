// FRAN-48 (TC-7): which provider a session's mark names, and which of those
// marks ship an official asset. Identity (`providerOf`) is deliberately kept
// apart from asset availability (`providerMarkAsset`): a provider whose brand
// kit we cannot use still has its own monogram, never the shared generic one.
import { describe, expect, it } from 'vitest';
import type { AgentRuntime } from '../../contract/common';
import type { Account } from '../../contract/multi-account';
import matrix from '../../src-tauri/src/session/adapter/capability-matrix.json';
import {
  initialMarkPhase,
  MARK_LAND_MS,
  nextMarkPhase,
  OFFICIAL_MARKS,
  PROVIDER_KINDS,
  providerMarkAsset,
  providerMarkClassName,
  providerMarkLabel,
  providerMonogram,
  providerOf,
  sessionProvider,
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

// MP-4: providerOf no longer names a runtime, so its switch is not exhaustive.
// MP-6: a vendor-CLI runtime is marked by its own name, so the runtimes that
// are NOT are the only ones written down. Every runtime the shared capability
// matrix lists is checked: one without a mark of its own fails HERE (it would
// land on `generic` without being an exception) until someone decides its mark.
const MARK_EXCEPTIONS: Partial<Record<AgentRuntime, ReturnType<typeof providerOf>>> = {
  'claude-code': 'claude',
  francois: 'generic',
  pi: 'generic',
};

describe('providerOf, every runtime', () => {
  it('marks each runtime deliberately', () => {
    const runtimes = Object.keys(matrix.cases) as AgentRuntime[];
    expect(runtimes).toEqual(expect.arrayContaining(['claude-code', 'francois', 'codex', 'grok', 'pi']));
    for (const runtime of runtimes) {
      const mark = MARK_EXCEPTIONS[runtime] ?? runtime;
      expect(PROVIDER_KINDS, `${runtime} has no mark of its own`).toContain(mark);
      expect(providerOf(runtime, undefined), runtime).toBe(mark);
    }
  });
});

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

// FRAN-49 (TC-8): a mark is still at rest, loops while live, and pops once on
// the turn's live → done edge — never at mount, never in a loop.
describe('live mark phases', () => {
  it('mounts live or still, never mid-pop', () => {
    expect(initialMarkPhase(true)).toBe('live');
    expect(initialMarkPhase(false)).toBe('idle');
  });

  it('pops only on the live → not-live edge', () => {
    expect(nextMarkPhase('live', false)).toBe('landing');
    expect(nextMarkPhase('idle', false)).toBe('idle');
  });

  it('a landing mark keeps landing until settled (a re-render never restarts it)', () => {
    expect(nextMarkPhase('landing', false)).toBe('landing');
  });

  it('going live again wins over any phase', () => {
    for (const p of ['idle', 'live', 'landing'] as const) expect(nextMarkPhase(p, true)).toBe('live');
  });

  it('the pop is the spec’s 280ms', () => {
    expect(MARK_LAND_MS).toBe(280);
  });

  it('classes carry size, provider and a non-idle phase', () => {
    expect(providerMarkClassName('claude', 16, 'idle')).toBe('provider-mark provider-mark--16 provider-mark--claude');
    expect(providerMarkClassName('grok', 12, 'live')).toBe(
      'provider-mark provider-mark--12 provider-mark--grok provider-mark--live',
    );
    expect(providerMarkClassName('codex', 24, 'landing', 'x')).toBe(
      'provider-mark provider-mark--24 provider-mark--codex provider-mark--landing x',
    );
  });
});

describe('sessionProvider', () => {
  it("reads the session's own account, so every surface names the same vendor", () => {
    const accounts = [account({ id: 'x', kind: 'openai-compatible', endpoint: { baseUrl: 'https://api.openai.com/v1', hasKey: true } })];
    expect(sessionProvider({ agentRuntime: 'francois', accountId: 'x' }, accounts)).toBe('openai');
  });

  it('falls back to the runtime alone when the account is gone', () => {
    expect(sessionProvider({ agentRuntime: 'claude-code', accountId: 'gone' }, [])).toBe('claude');
    expect(sessionProvider({ agentRuntime: 'codex', accountId: 'gone' }, [])).toBe('codex');
  });
});
