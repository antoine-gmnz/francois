// contract/multi-provider-seam.ts — the runtime capability table.
// Authored from specs/multi-provider-seam.md §5. Pure, no IPC: same idiom as
// isBusyStatus in contract/fleet-board.ts. Imports shared vocabulary from
// common.ts; never redefines it.
//
// FR-14 (amended 2026-08-14): the table keys on the AGENT RUNTIME, not the
// protocol. `mcp`, `subagents`, `skills`, `workflows`, `interactiveCommands`
// and `compaction` are properties of who owns the loop — a `francois`-runtime
// session has the same gaps whichever dialect it speaks. `remoteControl` and
// `usageBar` are genuinely vendor-shaped rather than runtime-shaped, but stay
// here anyway: both are false for every non-Anthropic configuration, and
// splitting one table into two to express that would cost more than it says.
//
// Reserved name: `ProviderCapabilities` is deliberately NOT spent here. It
// belongs to the model-level flag set (streaming, vision, reasoning,
// parallel_tool_calls, structured_output) a later feature will need.

import type { AgentRuntime, RuntimeCapabilities, RuntimeCapability } from './common';
import type { AccountKind } from './multi-account';

export type { CapabilityState, RuntimeCapability, RuntimeCapabilities } from './common';

const CAPABILITIES: Record<AgentRuntime, RuntimeCapabilities> = {
  'claude-code': {
    mcp: { available: true },
    subagents: { available: true },
    skills: { available: true },
    skillsInstall: { available: true },
    workflows: { available: true },
    interactiveCommands: { available: true },
    permissions: { available: true },
    remoteControl: { available: true },
    usageBar: { available: true },
    compaction: { available: true },
    steering: { available: false, reason: "Steering isn't available on this provider yet." },
    followUps: { available: false, reason: "Follow-ups aren't available on this provider yet." },
    resumableSessions: { available: false, reason: "Resumable sessions aren't available on this provider yet." },
    modelSwitching: { available: true },
    images: { available: true },
    contextMetrics: { available: false, reason: "Context metrics aren't available on this provider yet." },
    costMetrics: { available: false, reason: "Cost metrics aren't available on this provider yet." },
  },
  // Every `false` here is a CURRENT gap, not a permanent property of the runner,
  // except `remoteControl` and `usageBar` — those two are genuinely Anthropic
  // services with nothing to port. The wording carries that difference: a gap
  // reads "yet", a vendor service states what it is. Interoperable capabilities
  // are the point of the whole arc (specs/capability-registry.md), so a reason
  // line that reads "X is a Claude Code feature" would be writing the gap into
  // the architecture.
  francois: {
    mcp: { available: false, reason: "MCP servers aren't available on this provider yet." },
    subagents: { available: false, reason: "Subagents aren't available on this provider yet." },
    // multi-provider-openai FR-23..FR-27: a skill is markdown instructions, and
    // the Francois loop injects the installed set into its system message —
    // the one capability that actually ports across runtimes. See
    // OpenAiAdapter's skills.rs for the injection and specs/multi-provider-
    // openai.md §4 "Core — skills" for why this is the sole exception.
    skills: { available: true },
    // FR-26: install is a DIFFERENT capability from skills, and it does not
    // open up with it. Enabling a plugin writes Claude Code's own
    // `~/.claude/settings.json` — that runner's control surface, not ours —
    // so this stays a gap even once the model can see and follow skills.
    skillsInstall: {
      available: false,
      reason: "Installing skills isn't available on this provider yet.",
    },
    workflows: { available: false, reason: "Workflows aren't available on this provider yet." },
    interactiveCommands: {
      available: false,
      reason: "Slash commands aren't available on this provider yet.",
    },
    // This adapter IS the permission gate (multi-provider-openai FR-9..FR-13):
    // nothing executes without our approval step, so the cards and the rules
    // editor govern it exactly as they govern a Claude session.
    permissions: { available: true },
    remoteControl: { available: false, reason: 'Remote Control is an Anthropic service.' },
    usageBar: { available: false, reason: 'This provider bills per token, not against a plan.' },
    compaction: { available: false, reason: "Compaction isn't available on this provider yet." },
    steering: { available: false, reason: "Steering isn't available on this provider yet." },
    followUps: { available: false, reason: "Follow-ups aren't available on this provider yet." },
    resumableSessions: { available: false, reason: "Resumable sessions aren't available on this provider yet." },
    modelSwitching: { available: true },
    images: { available: true },
    contextMetrics: { available: false, reason: "Context metrics aren't available on this provider yet." },
    costMetrics: { available: false, reason: "Cost metrics aren't available on this provider yet." },
  },
  // Codex App Server: native discovery, skills, collaboration, compaction,
  // durable threads and token metrics. Request replies require a live generation.
  codex: {
    mcp: { available: true },
    subagents: { available: true },
    skills: { available: true },
    skillsInstall: { available: true },
    workflows: { available: false, reason: 'Workflows are not available for Codex sessions.' },
    interactiveCommands: { available: true },
    permissions: { available: false, reason: 'Native approvals require a live Codex connection.' },
    remoteControl: { available: false, reason: 'Start a Codex session to connect remote control.' },
    usageBar: { available: true },
    compaction: { available: true },
    steering: { available: false, reason: 'Steering is not integrated yet; messages are queued for the next turn.' },
    followUps: { available: false, reason: 'Messages are queued by Francois for the next turn.' },
    resumableSessions: { available: true },
    modelSwitching: { available: true },
    images: { available: true },
    contextMetrics: { available: true },
    costMetrics: { available: false, reason: 'Codex does not report a monetary cost for ChatGPT plan turns.' },
  },
  // multi-provider-grok FR-26, amended by FRAN-7 (MP-5). Grok owns its own loop
  // like claude-code and codex, now over the generic ACP transport (`grok agent
  // stdio`, one long-lived child per session) instead of the one-shot headless
  // mode — so its approvals and questions reach the cards.
  //
  // `permissions` is live-only, exactly like codex's: the agent's
  // `session/request_permission` can only be answered while its connection is
  // up. Rules stay Claude Code's (`permissionRulesCapability`). `usageBar`
  // diverges from BOTH other rows: a Grok CLI session bills against a
  // SuperGrok / X Premium+ plan, which is neither francois' "bills per token,
  // not against a plan" nor codex's ChatGPT wording — so it gets its own
  // sentence rather than reusing either.
  grok: {
    mcp: { available: false, reason: "MCP servers aren't available on this provider yet." },
    subagents: { available: false, reason: "Subagents aren't available on this provider yet." },
    // Grok has its own MCP-configured skills-adjacent surface, but the panes read
    // Claude Code's control surface; inverting discovery is capability-registry.
    skills: { available: false, reason: "Skills aren't available on this provider yet." },
    skillsInstall: {
      available: false,
      reason: "Installing skills isn't available on this provider yet.",
    },
    workflows: { available: false, reason: "Workflows aren't available on this provider yet." },
    interactiveCommands: {
      available: false,
      reason: "Slash commands aren't available on this provider yet.",
    },
    permissions: { available: false, reason: 'Grok approvals require a live Grok connection.' },
    remoteControl: { available: false, reason: 'Remote Control is an Anthropic service.' },
    usageBar: {
      available: false,
      reason: 'A Grok CLI session bills against your SuperGrok / X Premium+ plan.',
    },
    compaction: { available: false, reason: "Compaction isn't available on this provider yet." },
    steering: { available: false, reason: "Steering isn't available on this provider yet." },
    followUps: { available: false, reason: "Follow-ups aren't available on this provider yet." },
    resumableSessions: { available: false, reason: "Resumable sessions aren't available on this provider yet." },
    modelSwitching: { available: true },
    images: { available: true },
    contextMetrics: { available: false, reason: "Context metrics aren't available on this provider yet." },
    costMetrics: { available: false, reason: "Cost metrics aren't available on this provider yet." },
  },
  // MP-6 (FRAN-8): Google's `gemini` CLI over the same generic ACP transport
  // as grok — the same live-only `permissions`, and no MCP/skills/agents
  // surface Francois reads yet.
  gemini: {
    mcp: { available: false, reason: "MCP servers aren't available on this provider yet." },
    subagents: { available: false, reason: "Subagents aren't available on this provider yet." },
    skills: { available: false, reason: "Skills aren't available on this provider yet." },
    skillsInstall: {
      available: false,
      reason: "Installing skills isn't available on this provider yet.",
    },
    workflows: { available: false, reason: "Workflows aren't available on this provider yet." },
    interactiveCommands: {
      available: false,
      reason: "Slash commands aren't available on this provider yet.",
    },
    permissions: { available: false, reason: 'Gemini approvals require a live Gemini connection.' },
    remoteControl: { available: false, reason: 'Remote Control is an Anthropic service.' },
    usageBar: { available: false, reason: 'A Gemini CLI session uses the quota of your Google sign-in.' },
    compaction: { available: false, reason: "Compaction isn't available on this provider yet." },
    steering: { available: false, reason: "Steering isn't available on this provider yet." },
    followUps: { available: false, reason: "Follow-ups aren't available on this provider yet." },
    resumableSessions: { available: false, reason: "Resumable sessions aren't available on this provider yet." },
    modelSwitching: { available: true },
    images: { available: true },
    contextMetrics: { available: false, reason: "Context metrics aren't available on this provider yet." },
    costMetrics: { available: false, reason: "Cost metrics aren't available on this provider yet." },
  },
  pi: {
    mcp: { available: false, reason: 'Runtime is not connected.' },
    subagents: { available: false, reason: 'Runtime is not connected.' },
    skills: { available: false, reason: 'Runtime is not connected.' },
    skillsInstall: { available: false, reason: 'Runtime is not connected.' },
    workflows: { available: false, reason: 'Runtime is not connected.' },
    interactiveCommands: { available: false, reason: 'Runtime is not connected.' },
    permissions: { available: false, reason: 'Runtime is not connected.' },
    remoteControl: { available: false, reason: 'Runtime is not connected.' },
    usageBar: { available: false, reason: 'Runtime is not connected.' },
    compaction: { available: false, reason: 'Runtime is not connected.' },
    steering: { available: false, reason: 'Runtime is not connected.' },
    followUps: { available: false, reason: 'Runtime is not connected.' },
    resumableSessions: { available: false, reason: 'Runtime is not connected.' },
    modelSwitching: { available: false, reason: 'Runtime is not connected.' },
    images: { available: false, reason: 'Runtime is not connected.' },
    contextMetrics: { available: false, reason: 'Runtime is not connected.' },
    costMetrics: { available: false, reason: 'Runtime is not connected.' },
  },
};

export function runtimeCapabilities(runtime: AgentRuntime): RuntimeCapabilities {
  return CAPABILITIES[runtime];
}

// ------------------------------------------------------- runtime descriptor
//
// MP-4 (FRAN-6): the frontend mirror of the core's `ProviderDescriptor`
// (src-tauri/src/session/adapter/descriptor.rs) — the per-runtime facts that
// are NOT capability states. Helpers in src/ read a field here instead of
// comparing a runtime or an account kind to a provider's name.
// multi-provider-seam.test.ts parses descriptor.rs and holds the two to the
// same account kind and live-only keys.

export interface RuntimeDescriptor {
  /** The one account kind whose sessions this runtime drives (`account_kind`). */
  accountKind: AccountKind;
  /** Keys supported only while the negotiated live transport exists (`live_only_keys`). */
  liveOnlyKeys: readonly RuntimeCapability[];
  /** The runtime's own name, in copy that is about the runtime rather than the vendor. */
  name: string;
  /** MCP servers authenticate through the runtime's own native flow, not Claude's. */
  nativeMcpAuth: boolean;
  /** A profile's system prompt and argv configure the runtime's own config, not Claude's. */
  nativeProfileConfig: boolean;
}

const DESCRIPTORS: Record<AgentRuntime, RuntimeDescriptor> = {
  'claude-code': {
    accountKind: 'claude-code-oauth',
    liveOnlyKeys: [],
    name: 'Claude Code',
    nativeMcpAuth: false,
    nativeProfileConfig: false,
  },
  francois: {
    accountKind: 'openai-compatible',
    liveOnlyKeys: [],
    name: 'Francois',
    nativeMcpAuth: false,
    nativeProfileConfig: false,
  },
  codex: {
    accountKind: 'codex-cli',
    liveOnlyKeys: ['permissions', 'remoteControl'],
    name: 'Codex',
    nativeMcpAuth: true,
    nativeProfileConfig: true,
  },
  grok: {
    accountKind: 'grok-cli',
    liveOnlyKeys: ['permissions'],
    name: 'Grok',
    nativeMcpAuth: false,
    nativeProfileConfig: false,
  },
  gemini: {
    accountKind: 'gemini-cli',
    liveOnlyKeys: ['permissions'],
    name: 'Gemini',
    nativeMcpAuth: false,
    nativeProfileConfig: false,
  },
  pi: {
    accountKind: 'pi',
    liveOnlyKeys: [],
    name: 'Pi',
    nativeMcpAuth: false,
    nativeProfileConfig: false,
  },
};

export function runtimeDescriptor(runtime: AgentRuntime): RuntimeDescriptor {
  return DESCRIPTORS[runtime];
}

/**
 * The runtime whose sessions an account kind drives — the core's
 * `descriptor_for_kind`, read backwards off `accountKind` (a bijection).
 */
export function runtimeForAccountKind(kind: AccountKind): AgentRuntime {
  const runtimes = Object.keys(DESCRIPTORS) as AgentRuntime[];
  // Total by construction: every AccountKind is some row's accountKind (tested).
  return runtimes.find((r) => DESCRIPTORS[r].accountKind === kind) ?? 'claude-code';
}
