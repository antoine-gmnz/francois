// cohorte-native-v4 FR-33/FR-34 — the `cohorte:<root>[/<ticket>]` main-pane tab id.
//
// A root contains `/` itself, so the id alone is ambiguous: `cohorte:/repo/orbit/T-42`
// is root `/repo/orbit` + ticket `T-42`, or root `/repo/orbit/T-42`. The parser
// therefore resolves against the roots the core has detected. A state persisted
// by the retired integration (`cohorte:run_x`) is not an absolute path, so it is
// never mistaken for one of these.

const PREFIX = 'cohorte:';
// `~/` is a home-relative root as the demo fleet writes it; a stale `run_x` matches none of these.
const ABSOLUTE = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/;

export interface CohorteTabRef {
  root: string;
  /** null = the Tickets list; a ticket id = that ticket's feature view. */
  ticket: string | null;
}

export function cohorteTabId(root: string, ticket?: string | null): `cohorte:${string}` {
  return ticket ? `${PREFIX}${root}/${ticket}` : `${PREFIX}${root}`;
}

/** Shape test only: `cohorte:` + an absolute path. Needs no detection state, so shell code can branch on it. */
export function isCohorteTab(tab: string): boolean {
  return tab.startsWith(PREFIX) && ABSOLUTE.test(tab.slice(PREFIX.length));
}

/** Resolve a tab id against the detected roots; null for anything else (incl. a stale `cohorte:run_x`). */
export function parseCohorteTab(tab: string, roots: readonly string[]): CohorteTabRef | null {
  if (!isCohorteTab(tab)) return null;
  const body = tab.slice(PREFIX.length);
  // Longest root first so a root nested under another still wins.
  for (const root of [...roots].sort((a, b) => b.length - a.length)) {
    if (body === root) return { root, ticket: null };
    if (body.startsWith(`${root}/`)) {
      const ticket = body.slice(root.length + 1);
      if (ticket !== '' && !/[\\/]/.test(ticket)) return { root, ticket };
    }
  }
  return null;
}
