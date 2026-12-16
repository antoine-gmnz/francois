// jira-cohorte-bridge FR-2–FR-3 (JI-9, FRAN-36) — the frontend's copy of the Jira ↔ cohorte
// key-prefix link. The core's `src-tauri/src/jira/link.rs` is authoritative (it gates the draft,
// the host and the writes); this mirror lets the picker, the roster and the session panel follow
// the cohorte store live, without a round-trip per render. Both are tested on the same vectors.
// Shared by `features/jira` and `features/cohorte`, hence `src/lib`.
//
// FR-5 (JI-13): a ticket's tracker `key`, when it is a Jira one, decides alone; else the prefix does.

import type { CohorteTicket, CohorteTicketStatus } from '../../contract/cohorte-native-v4';

/** cohorte's `slug(title, 48)`. */
export const COHORTE_ID_MAX = 48;
/** FR-3: a longer `norm(key)` could be cut by the slug — Francois refuses to file it. */
export const KEY_PREFIX_MAX = 40;
/** FR-8: the title is one line of at most 120 chars. */
export const TITLE_MAX_CHARS = 120;

/** FR-2: lowercased, `_` → `-`. */
export function normKey(key: string): string {
  return key.trim().toLowerCase().replace(/_/g, '-');
}

/** FR-3: the key fits in a cohorte id without the 48-char cut reaching it. */
export function isFileableKey(key: string): boolean {
  return normKey(key).length <= KEY_PREFIX_MAX;
}

/** cohorte's `slug` (`engine/dist/shared/blocks.js`), verbatim. */
export function cohorteSlug(s: string, max = COHORTE_ID_MAX): string {
  const out = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return out.slice(0, max).replace(/-+$/, '') || 'ticket';
}

/** FR-8: `"<KEY> <short name>"`, one line, ≤ 120 chars; the key is never cut. */
export function cohorteTitle(key: string, name: string): string {
  const k = key.trim();
  // eslint-disable-next-line no-control-regex
  const flat = name.replace(/[\u0000-\u001f\u007f]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  if (!flat) return k;
  const room = Math.max(0, TITLE_MAX_CHARS - [...k].length - 1);
  return `${k} ${[...flat].slice(0, room).join('').trimEnd()}`;
}

/** FR-8 preview: the id cohorte gives the title when nothing else has it (a collision adds `-2`). */
export function expectedCohorteId(title: string): string {
  return cohorteSlug(title, COHORTE_ID_MAX);
}

/** FR-3, id side: equals `norm(key)` or starts with `norm(key)-`. `orb-41` never matches `orb-412-…`. */
export function idMatchesKey(key: string, id: string): boolean {
  const p = normKey(key);
  return p !== '' && (id === p || id.startsWith(`${p}-`));
}

/** FR-3, title side: starts with the exact key (case-insensitive) then a space or the end. */
export function titleMatchesKey(key: string, title: string): boolean {
  const k = key.trim();
  const t = title.trimStart();
  if (!k || t.length < k.length || t.slice(0, k.length).toUpperCase() !== k.toUpperCase()) return false;
  return t.length === k.length || t[k.length] === ' ';
}

const JIRA_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;

/** FR-5: the Jira key Cohorte keeps on the ticket (pulled from Jira, or pushed to it). */
function refOf(t: CohorteTicket): string | null {
  return t.key && JIRA_KEY.test(t.key) ? t.key : null;
}

export function linksToKey(key: string, t: CohorteTicket): boolean {
  const ref = refOf(t);
  if (ref) return ref.toUpperCase() === key.trim().toUpperCase();
  return idMatchesKey(key, t.id) && titleMatchesKey(key, t.title);
}

export interface FoundCohorteTicket {
  ticket: CohorteTicket;
  /** *also filed as …*, most recently updated first. */
  others: string[];
}

/** FR-3: the most recently updated non-rejected match (a rejected one only when alone). */
export function findCohorteTicket(key: string, tickets: readonly CohorteTicket[]): FoundCohorteTicket | null {
  const hits = tickets.filter((t) => linksToKey(key, t));
  if (hits.length === 0) return null;
  const byRecent = (a: CohorteTicket, b: CohorteTicket) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id.localeCompare(b.id));
  const sorted = [...hits].sort((a, b) => Number(a.status === 'rejected') - Number(b.status === 'rejected') || byRecent(a, b));
  const [ticket, ...rest] = sorted;
  return { ticket, others: rest.sort(byRecent).map((t) => t.id) };
}

/** FR-10: cohorte drives the ticket while it is neither done nor rejected and not abandoned. */
export function isActiveLink(status: CohorteTicketStatus, phase: string | null | undefined): boolean {
  return status !== 'done' && status !== 'rejected' && phase !== 'abandoned';
}
