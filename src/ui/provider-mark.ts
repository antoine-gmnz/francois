// FRAN-48 (TC-7) — which vendor a session runs on, as a mark. Pure: the
// component (ProviderMark.tsx) is a thin renderer over this module.
//
// Two questions kept apart on purpose:
//   · IDENTITY — `providerOf(agentRuntime, account)`: the true provider, derived
//     from fields the contract already carries (nothing persisted, no contract
//     change). `generic` only when the vendor genuinely is unknown.
//   · ASSET — `providerMarkAsset(provider)`: whether an OFFICIAL brand-kit file
//     ships for it. Most do not (see src/assets/providers/README.md for each
//     vendor's terms), and those render their own one-letter monogram — so a
//     later permission is a one-line change to OFFICIAL_MARKS, and four
//     providers never collapse into one indistinguishable glyph.

import type { AgentRuntime, SessionMeta } from '../../contract/common';
import type { Account } from '../../contract/multi-account';

/**
 * The vendor's name, for the mark's accessible label and tooltip. Its keys ARE
 * the mark kinds (and their CSS modifier, `provider-mark--<kind>`), in rail
 * order — the one list a new mark is added to.
 */
const LABELS = {
  claude: 'Claude',
  openai: 'OpenAI',
  codex: 'Codex',
  grok: 'Grok',
  gemini: 'Gemini',
  generic: 'Custom endpoint',
} as const;

export type ProviderKind = keyof typeof LABELS;
export const PROVIDER_KINDS = Object.keys(LABELS) as readonly ProviderKind[];

function isProviderKind(value: string): value is ProviderKind {
  return Object.prototype.hasOwnProperty.call(LABELS, value);
}

/** Providers whose official brand-kit SVG ships in src/assets/providers/<provider>.svg. */
export const OFFICIAL_MARKS: readonly ProviderKind[] = ['openai'];

/** Endpoint hosts (exact, lowercased) per vendor mark. Anything else is `generic`. */
const ENDPOINT_HOSTS: Readonly<Partial<Record<ProviderKind, readonly string[]>>> = {
  claude: ['api.anthropic.com'],
  openai: ['api.openai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  grok: ['api.x.ai'],
};

/** Host of a base URL, lowercased, without port — tolerant of a missing scheme. */
function hostOf(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed === '') return '';
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    return withoutScheme.split(/[/:?#]/)[0]?.toLowerCase() ?? '';
  }
}

function endpointProvider(account: Account | null | undefined): ProviderKind | null {
  const baseUrl = account?.endpoint?.baseUrl;
  if (baseUrl === undefined) return null;
  const host = hostOf(baseUrl);
  const hit = PROVIDER_KINDS.find((kind) => ENDPOINT_HOSTS[kind]?.includes(host));
  return hit ?? 'generic';
}

/**
 * The provider a session's mark names.
 *
 * - `claude-code` is Claude — unless its account is an endpoint (the CLI honours
 *   ANTHROPIC_BASE_URL), in which case the endpoint host decides.
 * - `francois` (the in-app OpenAI-compatible loop) reads the vendor off the
 *   account's endpoint base URL, `generic` for an unknown host.
 * - `pi` is retired, read-only data: `generic`.
 * - every other runtime is a vendor CLI, marked by its own name when a mark of
 *   that name exists (MP-4: no runtime is named here), else `generic`.
 */
export function providerOf(agentRuntime: AgentRuntime, account: Account | null | undefined): ProviderKind {
  switch (agentRuntime) {
    case 'claude-code':
      return endpointProvider(account) ?? 'claude';
    case 'francois':
      return endpointProvider(account) ?? 'generic';
    case 'pi':
      return 'generic';
    default:
      return isProviderKind(agentRuntime) ? agentRuntime : 'generic';
  }
}

/**
 * The provider of a SESSION — `providerOf` over its own runtime and account.
 * Every surface that marks a session goes through this one call, so the same
 * session carries the same mark in the transcript, roster, Overview and Fleet.
 */
export function sessionProvider(
  session: Pick<SessionMeta, 'agentRuntime' | 'accountId'>,
  accounts: readonly Account[],
): ProviderKind {
  return providerOf(session.agentRuntime, accounts.find((a) => a.id === session.accountId));
}

export function providerMarkLabel(provider: ProviderKind): string {
  return LABELS[provider];
}

/**
 * One glyph, because a monogram has to stay legible at 12px. Claude and Codex
 * share an initial, so Codex takes the `>` of the terminal it lives in.
 */
const MONOGRAMS: Readonly<Record<ProviderKind, string>> = {
  claude: 'C',
  openai: 'O',
  codex: '>',
  grok: 'G',
  gemini: 'G',
  generic: '•',
};

export function providerMonogram(provider: ProviderKind): string {
  return MONOGRAMS[provider];
}

/** Bundled asset URLs by file name (`openai.svg` → `/assets/openai-<hash>.svg`). */
const URLS: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>('../assets/providers/*.svg', { query: '?url', import: 'default', eager: true }),
  ).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
);

/** The official mark's bundled URL, or '' when the provider renders its monogram. */
export function providerMarkAsset(provider: ProviderKind): string {
  if (!OFFICIAL_MARKS.includes(provider)) return '';
  return URLS[`${provider}.svg`] ?? '';
}

// ── FRAN-49 (TC-8) — the live mark ─────────────────────────────────────────
// A mark has three motion phases. `live` loops its provider's own @keyframes
// while the provider writes; `landing` is the single 280ms pop when the turn
// finishes (live → not live, observed by THIS mount — never at mount, so a
// restored or re-mounted mark of a finished turn never pops); `idle` is still.
// All the motion is CSS (provider-mark.css) — this only names the phase.

export type MarkPhase = 'idle' | 'live' | 'landing';

/** The pop's length (Figma 361:36718, "Turn lands · 280ms, single overshoot"). */
export const MARK_LAND_MS = 280;

/** The phase a mark first renders in: live or still — never mid-pop. */
export function initialMarkPhase(live: boolean): MarkPhase {
  return live ? 'live' : 'idle';
}

/**
 * The next phase when `live` is read again. Only the live → not-live edge
 * lands; a landing mark stays landing until its timer settles it (so a
 * re-render mid-pop never restarts or cuts it), and going live again wins.
 */
export function nextMarkPhase(phase: MarkPhase, live: boolean): MarkPhase {
  if (live) return 'live';
  return phase === 'live' ? 'landing' : phase;
}

/** The mark's classes: size, provider (which loop it plays), and phase. */
export function providerMarkClassName(
  provider: ProviderKind,
  size: number,
  phase: MarkPhase,
  className?: string,
): string {
  const parts = ['provider-mark', `provider-mark--${size}`, `provider-mark--${provider}`];
  if (phase !== 'idle') parts.push(`provider-mark--${phase}`);
  if (className) parts.push(className);
  return parts.join(' ');
}
