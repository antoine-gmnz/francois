import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { runtimeCapabilities, runtimeDescriptor, runtimeForAccountKind } from './multi-provider-seam';
import type { RuntimeCapability } from './multi-provider-seam';
import type { AgentRuntime } from './common';
import type { AccountKind } from './multi-account';

/**
 * MP-6 (FRAN-8): a Rust enum's variants → their serde names, read from the
 * core's own source — the other side of the contract, not the table under
 * test — so a runtime or kind added there is checked here with no edit.
 */
function rustEnum(path: string, name: string): Record<string, string> {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const body = new RegExp(`pub enum ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? '';
  return Object.fromEntries(
    [...body.matchAll(/#\[serde\(rename = "([^"]+)"\)\]\s*(\w+),/g)].map((m) => [m[2], m[1]]),
  );
}
const RUST_RUNTIME = rustEnum('../src-tauri/src/session/adapter/descriptor.rs', 'AgentRuntime') as Record<
  string,
  AgentRuntime
>;
const RUST_KIND = rustEnum('../src-tauri/src/vendor_cli.rs', 'AccountKind') as Record<string, AccountKind>;

// The two lists the table must stay exhaustive over. Written out rather than
// derived from the table itself — a test that reads its keys back off the thing
// under test would pass no matter which member went missing.
const LEGACY_CAPABILITIES: RuntimeCapability[] = [
  'mcp',
  'subagents',
  'skills',
  'skillsInstall',
  'workflows',
  'interactiveCommands',
  'permissions',
  'remoteControl',
  'usageBar',
  'compaction',
];

const ADDED_CAPABILITIES: RuntimeCapability[] = [
  'steering',
  'followUps',
  'resumableSessions',
  'modelSwitching',
  'images',
  'contextMetrics',
  'costMetrics',
];

const CAPABILITIES: RuntimeCapability[] = [...LEGACY_CAPABILITIES, ...ADDED_CAPABILITIES];

// Every runtime the core declares (read off its enum, above).
const RUNTIMES: AgentRuntime[] = Object.values(RUST_RUNTIME);

describe('the core enums this file reads', () => {
  it('include the runtimes and kinds every release has shipped', () => {
    expect(RUNTIMES).toEqual(expect.arrayContaining(['claude-code', 'francois', 'codex', 'grok', 'pi']));
    expect(Object.values(RUST_KIND)).toEqual(
      expect.arrayContaining(['claude-code-oauth', 'openai-compatible', 'codex-cli', 'grok-cli', 'pi']),
    );
  });
});

describe('runtimeCapabilities', () => {
  it('answers for every runtime', () => {
    for (const runtime of RUNTIMES) {
      expect(runtimeCapabilities(runtime)).toBeTruthy();
    }
  });

  it('is exhaustive over RuntimeCapability for every runtime (FR-15)', () => {
    for (const runtime of RUNTIMES) {
      const caps = runtimeCapabilities(runtime);
      expect(Object.keys(caps).sort()).toEqual([...CAPABILITIES].sort());
      for (const capability of CAPABILITIES) {
        expect(typeof caps[capability].available).toBe('boolean');
      }
    }
  });

  it('carries a reason iff the capability is unavailable (FR-14)', () => {
    for (const runtime of RUNTIMES) {
      const caps = runtimeCapabilities(runtime);
      for (const capability of CAPABILITIES) {
        const state = caps[capability];
        if (state.available) {
          expect(state.reason).toBeUndefined();
        } else {
          expect(state.reason).toBeTruthy();
          expect(state.reason!.trim().length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('preserves the available legacy capabilities on claude-code', () => {
    const caps = runtimeCapabilities('claude-code');
    for (const capability of LEGACY_CAPABILITIES) {
      expect(caps[capability].available).toBe(true);
    }
  });

  it('preserves model and image actions while disabling unimplemented added capabilities', () => {
    for (const runtime of RUNTIMES.filter((runtime) => runtime !== 'pi' && runtime !== 'codex')) {
      const caps = runtimeCapabilities(runtime);
      for (const capability of ADDED_CAPABILITIES) {
        expect(caps[capability].available).toBe(capability === 'modelSwitching' || capability === 'images');
      }
    }
  });

  it('enables no action on Pi without a live capability snapshot (FR-4)', () => {
    const caps = runtimeCapabilities('pi');
    for (const capability of CAPABILITIES) {
      expect(caps[capability]).toEqual({
        available: false,
        reason: 'Runtime is not connected.',
      });
    }
  });

  it('makes nothing available on the francois runtime yet, except skills and permissions', () => {
    // multi-provider-openai FR-23..FR-27: skills is the one capability that
    // ports across runtimes (markdown instructions, injected into the
    // system message) — every other gap in the table still holds. FR-26:
    // `skillsInstall` stays a gap even though `skills` itself opened up —
    // enabling a plugin writes Claude Code's own control surface, which
    // this feature never touches.
    //
    // multi-provider-codex FR-16: `permissions` is true here and it is not a
    // gap that closed — that adapter IS the gate (multi-provider-openai
    // FR-9..FR-13), so it was always governed by our cards. The member is new;
    // the truth it states is not.
    const caps = runtimeCapabilities('francois');
    for (const capability of CAPABILITIES) {
      const expected = capability === 'skills' || capability === 'permissions' || capability === 'modelSwitching' || capability === 'images';
      expect(caps[capability].available).toBe(expected);
    }
    expect(caps.skillsInstall.available).toBe(false);
  });

  it('exposes Codex native resources, agents, context, compaction and resume actions', () => {
    const caps = runtimeCapabilities('codex');
    for (const capability of CAPABILITIES) {
      expect(caps[capability].available).toBe(
        capability === 'interactiveCommands'
          || capability === 'usageBar'
          || capability === 'modelSwitching'
          || capability === 'images'
          || capability === 'mcp'
          || capability === 'skills'
          || capability === 'skillsInstall'
          || capability === 'subagents'
          || capability === 'compaction'
          || capability === 'resumableSessions'
          || capability === 'contextMetrics',
      );
    }
  });

  it('requires a live Codex connection for native approval cards', () => {
    const reason = runtimeCapabilities('codex').permissions.reason!;
    expect(reason).toBe('Native approvals require a live Codex connection.');
    expect(reason).not.toMatch(/yet/);
  });

  it('exposes Codex plan limits through the shared usage bar (FR-16)', () => {
    expect(runtimeCapabilities('codex').usageBar).toEqual({ available: true });
  });

  // multi-provider-grok FR-26.
  it('preserves only model and image actions on the grok runtime', () => {
    const caps = runtimeCapabilities('grok');
    for (const capability of CAPABILITIES) {
      expect(caps[capability].available).toBe(capability === 'modelSwitching' || capability === 'images');
    }
  });

  it('gives grok live-only approvals over its ACP connection (FR-26 as amended by MP-5)', () => {
    const reason = runtimeCapabilities('grok').permissions.reason!;
    expect(reason).toBe('Grok approvals require a live Grok connection.');
    expect(reason).not.toMatch(/yet/);
    expect(runtimeDescriptor('grok').liveOnlyKeys).toEqual(['permissions']);
  });

  it('gives grok its own usageBar wording distinct from francois (FR-26)', () => {
    // A Grok CLI session bills against a SuperGrok / X Premium+ plan — neither
    // francois' "bills per token" nor Codex's supported rate-limit endpoint is
    // the right description here.
    const grok = runtimeCapabilities('grok').usageBar.reason!;
    const francois = runtimeCapabilities('francois').usageBar.reason!;
    expect(grok).not.toBe(francois);
    expect(grok).toMatch(/SuperGrok|X Premium/);
    expect(grok).not.toMatch(/per token/);
  });

  // FR-14a: the table keys on the runtime alone. `protocol` is not a key here —
  // a francois-runtime session has the same gaps whichever dialect it speaks.
  it('keys on the runtime, not the protocol', () => {
    expect(runtimeCapabilities('francois')).toBe(runtimeCapabilities('francois'));
  });
});

// MP-4 (FRAN-6): the frontend mirror of the core's ProviderDescriptor. Checked
// against descriptor.rs itself, so the two tables cannot drift apart silently.
describe('runtimeDescriptor mirrors session/adapter/descriptor.rs', () => {
  const source = readFileSync(new URL('../src-tauri/src/session/adapter/descriptor.rs', import.meta.url), 'utf8');
  const rows = [
    ...source.matchAll(
      /static \w+: ProviderDescriptor = ProviderDescriptor \{[\s\S]*?runtime: AgentRuntime::(\w+),[\s\S]*?account_kind: AccountKind::(\w+),[\s\S]*?live_only_keys: &\[([^\]]*)\]/g,
    ),
  ];

  it('reads one row per runtime', () => {
    expect(rows.map((r) => RUST_RUNTIME[r[1]]).sort()).toEqual([...RUNTIMES].sort());
  });

  for (const [, variant, kind, keys] of rows) {
    const runtime = RUST_RUNTIME[variant];
    it(`${runtime}: same account kind and live-only keys`, () => {
      const live = [...keys.matchAll(/"(\w+)"/g)].map((m) => m[1]);
      expect(runtimeDescriptor(runtime).accountKind).toBe(RUST_KIND[kind]);
      expect([...runtimeDescriptor(runtime).liveOnlyKeys]).toEqual(live);
      expect(runtimeForAccountKind(RUST_KIND[kind])).toBe(runtime);
    });
  }

  it('names the runtime-owned copy and flags', () => {
    expect(runtimeDescriptor('codex').name).toBe('Codex');
    expect(runtimeDescriptor('codex').nativeMcpAuth).toBe(true);
    expect(runtimeDescriptor('codex').nativeProfileConfig).toBe(true);
    for (const r of ['claude-code', 'francois', 'grok', 'pi'] as AgentRuntime[]) {
      expect(runtimeDescriptor(r).nativeMcpAuth, r).toBe(false);
      expect(runtimeDescriptor(r).nativeProfileConfig, r).toBe(false);
    }
  });
});
