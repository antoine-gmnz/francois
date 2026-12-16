// jira-cohorte-bridge FR-1, FR-7–FR-9 (JI-9, FRAN-36; Figma 67 `346:33878`, L67 `349:35243`) — the
// pure half of New task › From a ticket › *Through cohorte*: when the section shows, what it
// defaults to, a linked ticket's cohorte line, the BECOMES A COHORTE TICKET rows, and the filing
// sequence (create → the CP0 strip the user types `yes` into → take → host). ThroughCohorte.tsx
// renders it; TicketTaskBody.tsx wires it.
//
// The filing never answers for the user: step 2 only opens cohorte's own confirmation PTY and
// waits for it to exit (cohorte-native-v4 FR-15/FR-16). Nothing here computes a reply.

import type { CohorteActData, CohorteDetection, CohorteFeatureState, CohorteTicket } from '../../../contract/cohorte-native-v4';
import type { AppError, Result, SessionMeta, TicketRef } from '../../../contract/common';
import type { CohorteDraftData, JiraCohorteSettings } from '../../../contract/jira-cohorte-bridge';
import type { JiraTicketDetail } from '../../../contract/jira-tickets';
import { findCohorteTicket, idMatchesKey, isActiveLink, isFileableKey, titleMatchesKey } from '../../lib/cohorte-jira-link';
import type { TicketLink } from '../../lib/cohorte-jira-root';
import type { CohorteRootState } from '../../lib/cohorteStore';
import { isWaitingOnYou } from '../cohorte/linkage';
import { missingForValidation } from '../cohorte/tickets';
import type { JiraSegmentState, WorkedLine } from './ticket-picker';

// ---------------------------------------------------------------- FR-1 / FR-7

export interface BridgeOffer {
  /** The project's detected cohorte root. */
  root: string;
  /** The detected CLI version — UI strings say it (spec §10.4), never a hard-coded one. */
  version: string | null;
}

/**
 * FR-1: Jira connected and mapped (the segment is `ready`), the bridge switch on (FR-22), and the
 * ticket's project root has cohorte `detected` — which already means `>=1.0.0 <2.0.0`
 * (cohorte-native-v4 FR-5). Anything else: no bridge surface, and JI-5 is unchanged.
 */
export function bridgeOffer(segment: JiraSegmentState, bridge: JiraCohorteSettings | null, detection: CohorteDetection | undefined, key: string): BridgeOffer | null {
  if (segment !== 'ready' || !bridge?.enabled) return null;
  if (detection?.state !== 'detected' || !detection.root) return null;
  if (!isFileableKey(key)) return null;
  return { root: detection.root, version: detection.cli?.version ?? null };
}

export type WorkMode = 'session' | 'cohorte';

/** FR-23 *Offer "Through cohorte" first*: on (default) ⇒ Through cohorte is selected. */
export function defaultWorkMode(offer: BridgeOffer | null, bridge: JiraCohorteSettings | null): WorkMode {
  return offer && (bridge?.offerCohorteFirst ?? true) ? 'cohorte' : 'session';
}

/**
 * What the detail pane shows. A filing in progress is latched: step 1 files the ticket, its
 * `ticket.changed` lands in the cohorte store and the ticket becomes *linked* mid-run — the pane
 * must keep the filing layout (and its footer) until the run ends instead of flipping to the
 * linked view under the user's strip.
 */
export function filingView<L>(offer: BridgeOffer | null, linked: L | null, mode: WorkMode, running: boolean): { filing: boolean; linked: L | null } {
  if (running) return { filing: true, linked: null };
  return { filing: !!offer && !linked && mode === 'cohorte', linked };
}

// ---------------------------------------------------------------- the linked ticket's line

export type LineTone = 'attention' | 'running' | 'neutral';

/**
 * FR-7 / Figma 67: a linked ticket shows its cohorte state instead of the How-to-work-it choice
 * and instead of a session's status in the list (*cohorte · autopilot · review round 1*). Violet only when it waits on *you*.
 */
export function cohorteLine(ticket: CohorteTicket, state: CohorteFeatureState | undefined): { text: string; tone: LineTone } {
  const w = state?.waiting.code ?? 'none';
  const onYou = isWaitingOnYou(w);
  const cp = state?.feature.checkpoint?.kind;
  if (onYou) {
    const what = w === 'lead' ? 'lead asks' : w === 'error' ? 'failed' : w === 'lost' ? 'driver stopped' : cp ? cp.toUpperCase() : w;
    return { text: `cohorte · ${what} · waiting on you`, tone: 'attention' };
  }
  const phase = state?.feature.phase;
  if (phase === 'autopilot' && state && state.feature.rounds > 0) {
    return { text: `cohorte · autopilot · review round ${state.feature.rounds}`, tone: state.drive?.running ? 'running' : 'neutral' };
  }
  return { text: `cohorte · ${phase && phase !== ticket.status ? `${ticket.status} · ${phase}` : ticket.status}`, tone: state?.drive?.running ? 'running' : 'neutral' };
}

/**
 * Figma 67: a picker row whose ticket cohorte already has shows the cohorte line in place of a
 * session's status (FR-7) — in the row's one state colour. `rootOf` resolves the row's project
 * to its detected cohorte root (null: no bridge there); `link` says whether that root's keys are of
 * the ticket's site (jira-multi-account FR-49).
 */
export function cohorteRowLine(ticket: Pick<TicketRef, 'site' | 'key'>, root: string | null, roots: Readonly<Record<string, CohorteRootState>>, link: TicketLink | null): WorkedLine | null {
  const state = root && link?.(root, ticket) ? roots[root] : undefined;
  if (!state) return null;
  const found = findCohorteTicket(ticket.key, state.tickets);
  if (!found) return null;
  const feature = state.features[found.ticket.id];
  const line = cohorteLine(found.ticket, feature);
  return { text: line.text, kind: line.tone === 'attention' ? 'question' : line.tone === 'running' ? 'running' : 'idle', sessionId: '' };
}

/** FR-10: the linked cohorte ticket drives this Jira ticket — Start / Hand back writes are off. */
export function drivesTicket(ticket: CohorteTicket | null | undefined, state: CohorteFeatureState | undefined): boolean {
  return !!ticket && isActiveLink(ticket.status, state?.feature.phase);
}

/**
 * FR-10, the unknown case: the bridge could apply (Jira on, a ticket, a detected cohorte root) but either
 * the bridge switch or that root's tickets have not been read yet. Until then the ticket's write
 * surface waits — an empty ticket list means "not read", never "cohorte does not drive it" (the
 * core refuses those writes with `JIRA_COHORTE_READING` too).
 */
export function cohorteReading(jiraOn: boolean, bridge: JiraCohorteSettings | null, key: string | null, root: string | null, loaded: boolean | undefined): boolean {
  // Jira off: no bridge (FR-1), and its settings are never read — jira-tickets unchanged.
  if (!jiraOn || !key || !root) return false;
  if (bridge === null) return true;
  return bridge.enabled && !loaded;
}

// ---------------------------------------------------------------- FR-8 preview

export interface PreviewRow {
  field: string;
  value: string;
  /** Dimmed: a field left for the lead, or a note. */
  muted?: boolean;
}

/** BECOMES A COHORTE TICKET — each row `cohorte field ← Jira source` (FR-8). */
export function previewRows(draft: CohorteDraftData, detail: Pick<JiraTicketDetail, 'type' | 'priority'>, todoCountsAsValidated: boolean): PreviewRow[] {
  const a = draft.action;
  const n = a.criteria?.length ?? 0;
  const rows: PreviewRow[] = [
    { field: 'type', value: `${a.type ?? 'feature'} ← Jira ${detail.type}` },
    { field: 'need', value: '← the Jira link, then the description' },
    { field: 'criteria', value: n === 0 ? 'none — the ticket has no acceptance criteria' : `← the ${n} acceptance ${n === 1 ? 'criterion' : 'criteria'}`, muted: n === 0 },
    a.requester
      ? { field: 'requester', value: `${a.requester} ← reporter` }
      : { field: 'requester', value: 'none — the ticket has no reporter', muted: true },
  ];
  if (a.key) rows.push({ field: 'key', value: `${a.key} — linked to this issue, no second one is created` });
  if (a.priority) rows.push({ field: 'priority', value: `${a.priority} ← Jira ${detail.priority ?? ''}`.trimEnd() });
  rows.push({ field: 'value · out of scope', value: 'left empty — the lead asks you at CP1', muted: true });
  rows.push(
    todoCountsAsValidated
      ? { field: 'status', value: 'backlog — Jira To Do counts as validated, no CP0 (you type yes)' }
      : { field: 'status', value: 'validate — waits for CP0 in cohorte' },
  );
  if (draft.folded.length > 0) rows.push({ field: 'note', value: `${draft.folded.join(' and ')} sent inside need — this cohorte has no flag for it`, muted: true });
  return rows;
}

/** Why Cohorte would refuse this ticket as it is in Jira; null when it can be filed. */
export function filingBlocker(draft: CohorteDraftData): string | null {
  const missing = missingForValidation(draft.action);
  return missing && `${missing} Add it in Jira, then pick the ticket again — or work it in a session.`;
}

/** `ticket create --key` came with Cohorte 1.1.0. */
const takesKey = (version: string | null): boolean => {
  const [major, minor] = (version ?? '').split('.').map(Number);
  return major > 1 || (major === 1 && minor >= 1);
};

/**
 * A project whose tickets Cohorte itself keeps in Jira (`tickets.provider: jira`) sends every ticket
 * it creates to Jira. Before 1.1.0 it cannot be told that this one is there already: filing it would
 * make a second issue. The core then checks that the key is of the project Cohorte writes to.
 */
export function pullInstead(provider: string | null | undefined, version: string | null, key: string): string | null {
  if (provider !== 'jira' || takesKey(version)) return null;
  return `Cohorte keeps this project's tickets in Jira itself. To file ${key} from here, update it: npm i -g @plica/cohorte@latest.`;
}

export function filingFooter(title: string): string {
  return `Files "${title}", then cohorte take — the lead opens here.`;
}

// ---------------------------------------------------------------- FR-9 filing

export type FilingStep = 'create' | 'confirm' | 'take' | 'host';

export type FilingResult =
  | { ok: true; session: SessionMeta; cohorteId: string }
  | { ok: false; step: FilingStep; message: string; code?: string; cohorteId?: string };

export interface FilingDeps {
  /** Step 1: `cohorte_act { ticket-create }` — relayed, `--status validate`. */
  create: () => Promise<Result<CohorteActData>>;
  /**
   * Step 2: open the existing CP0 decision (`cp0 → backlog`) as the confirmation strip and resolve
   * when its PTY exits — `true` only on exit 0. Only what the user types reaches the PTY.
   */
  confirmBacklog: (cohorteId: string) => Promise<{ ok: true } | { ok: false; message?: string }>;
  /** Step 3: `cohorte_act { take }`. */
  take: (cohorteId: string) => Promise<Result<CohorteActData>>;
  /** Step 4: `jira_cohorte_host`. */
  host: (cohorteId: string) => Promise<Result<SessionMeta>>;
  onStep?: (step: FilingStep) => void;
}

const failed = (step: FilingStep, e: AppError, cohorteId?: string, suffix = ''): FilingResult => ({
  ok: false,
  step,
  message: `${e.message}${suffix}`,
  code: e.code,
  ...(cohorteId ? { cohorteId } : {}),
});

/**
 * FR-9, in order, stopping at the first failure. The id comes from the create document, never
 * from output text; it must carry the key (FR-3) or the filing stops with
 * `JIRA_COHORTE_ID_MISMATCH` — the ticket then waits in cohorte's `validate`. With
 * *A Jira ticket in To Do counts as validated* off, steps 2–3 are skipped: the ticket waits in
 * `validate` for CP0 in cohorte, and only the host is opened.
 */
export async function fileThroughCohorte(key: string, todoCountsAsValidated: boolean, deps: FilingDeps): Promise<FilingResult> {
  deps.onStep?.('create');
  const created = await deps.create();
  if (!created.ok) return failed('create', created.error);
  const t = created.data.ticket;
  if (!t) {
    return { ok: false, step: 'create', message: 'cohorte filed the ticket but did not say under which id — find it in the cohorte view.' };
  }
  const id = t.id;
  if (!idMatchesKey(key, id) || !titleMatchesKey(key, t.title)) {
    return {
      ok: false,
      step: 'create',
      code: 'JIRA_COHORTE_ID_MISMATCH',
      cohorteId: id,
      message: `cohorte filed it as ${id}, which does not carry ${key} — it waits in validate.`,
    };
  }
  if (todoCountsAsValidated) {
    deps.onStep?.('confirm');
    const confirmed = await deps.confirmBacklog(id);
    if (!confirmed.ok) {
      return { ok: false, step: 'confirm', cohorteId: id, message: confirmed.message ?? `Filed in cohorte as ${id}, waiting for CP0 there.` };
    }
    deps.onStep?.('take');
    const taken = await deps.take(id);
    if (!taken.ok) return failed('take', taken.error, id, ` — ${id} stays in the backlog.`);
  }
  deps.onStep?.('host');
  const hosted = await deps.host(id);
  if (!hosted.ok) return failed('host', hosted.error, id, todoCountsAsValidated ? ` — ${id} is taken; open it from the cohorte view.` : '');
  return { ok: true, session: hosted.data, cohorteId: id };
}
