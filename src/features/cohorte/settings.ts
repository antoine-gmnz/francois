// cohorte-native-v4 FR-38 — Settings · Cohorte, as pure view-model helpers.

import type { CohorteDetection, CohorteHealth, CohorteHealthCheck, CohorteMetrics } from '../../../contract/cohorte-native-v4';

export type PageMode = 'loading' | 'detected' | 'cli-missing' | 'cli-incompatible' | 'not-detected';

export const INSTALL_HINT = 'npm i -g @plica/cohorte && cohorte install';
export const INIT_COMMAND = '/cohorte-setup';

export function pageMode(d: CohorteDetection | null | undefined): PageMode {
  return d ? d.state : 'loading';
}

/** `<root> · cohorte <version> · account <label>` */
export function detectionLine(d: CohorteDetection, accountLabel: string | null): string {
  const parts = [d.root ?? ''];
  if (d.cli) parts.push(`cohorte ${d.cli.version}`);
  if (accountLabel) parts.push(`account ${accountLabel}`);
  return parts.filter((p) => p !== '').join(' · ');
}

export function unsupportedLine(d: CohorteDetection): string {
  const v = d.cli?.version ?? 'unknown';
  return `cohorte ${v} is not supported — Francois needs ${d.supportedRange}.`;
}

/** `11 ok · 2 warn` — zero `bad`/`skip` counts are left out. */
export function healthSummaryLine(h: CohorteHealth): string {
  const { ok, warn, bad, skip } = h.summary;
  const parts = [`${ok} ok`];
  if (warn) parts.push(`${warn} warn`);
  if (bad) parts.push(`${bad} bad`);
  if (skip) parts.push(`${skip} skipped`);
  return parts.join(' · ');
}

/** Every check that is not `ok`/`skip`, worst first. */
export function problemChecks(h: CohorteHealth): CohorteHealthCheck[] {
  const rank = { bad: 0, warn: 1, ok: 2, skip: 3 } as const;
  return h.checks.filter((c) => c.status === 'warn' || c.status === 'bad').sort((a, b) => rank[a.status] - rank[b.status]);
}

export function costFigure(m: CohorteMetrics): string {
  return `$${m.costUsd.toFixed(2)}`;
}

/** Cost of one feature on its header. */
export function costLabel(usd: number): string {
  return usd < 0.005 ? '$0' : `$${usd.toFixed(2)}`;
}
