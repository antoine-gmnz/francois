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

import type { AgentRuntime } from '../../contract/common';
import type { Account } from '../../contract/multi-account';

export const PROVIDER_KINDS = ['claude', 'openai', 'codex', 'grok', 'gemini', 'generic'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Providers whose official brand-kit SVG ships in src/assets/providers/<provider>.svg. */
export const OFFICIAL_MARKS: readonly ProviderKind[] = ['openai'];

/** Endpoint hosts (exact, lowercased) whose vendor is known. Anything else is `generic`. */
const ENDPOINT_HOSTS: Readonly<Record<string, ProviderKind>> = {
  'api.anthropic.com': 'claude',
  'api.openai.com': 'openai',
  'generativelanguage.googleapis.com': 'gemini',
  'api.x.ai': 'grok',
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
  return ENDPOINT_HOSTS[hostOf(baseUrl)] ?? 'generic';
}

/**
 * The provider a session's mark names. Exhaustive over `AgentRuntime` with no
 * default arm, so a sixth runtime fails to typecheck here.
 *
 * - `claude-code` is Claude — unless its account is an endpoint (the CLI honours
 *   ANTHROPIC_BASE_URL), in which case the endpoint host decides.
 * - `codex` / `grok` name their own CLI.
 * - `francois` (the in-app OpenAI-compatible loop) reads the vendor off the
 *   account's endpoint base URL, `generic` for an unknown host.
 * - `pi` is retired, read-only data: `generic`.
 */
export function providerOf(agentRuntime: AgentRuntime, account: Account | null | undefined): ProviderKind {
  switch (agentRuntime) {
    case 'claude-code':
      return endpointProvider(account) ?? 'claude';
    case 'codex':
      return 'codex';
    case 'grok':
      return 'grok';
    case 'francois':
      return endpointProvider(account) ?? 'generic';
    case 'pi':
      return 'generic';
  }
}

const LABELS: Readonly<Record<ProviderKind, string>> = {
  claude: 'Claude',
  openai: 'OpenAI',
  codex: 'Codex',
  grok: 'Grok',
  gemini: 'Gemini',
  generic: 'Custom endpoint',
};

/** The vendor's name, for the mark's accessible label and tooltip. */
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
