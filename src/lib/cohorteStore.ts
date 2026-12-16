// cohorte-native-v4 FR-20 — the frontend mirror of the core's Cohorte state, per
// root. A STANDALONE store (not a slice of `useStore`): nothing about Cohorte
// belongs on the app store, and keeping it apart is what lets the retirement
// guard keep asserting the app store carries no Cohorte keys.
//
// Fed only by `francois://cohorte/event` (applyEvent) plus the two one-shot
// reads the contract defines without an event — `cohorte_tickets` (hydrate, for
// events missed before the listener existed) and `cohorte_metrics` (Settings).
// The frontend never polls the CLI itself.

import { create } from 'zustand';
import type {
  CohorteDetection,
  CohorteEvent,
  CohorteFeatureState,
  CohorteHealth,
  CohortePersonDecision,
  CohorteMetrics,
  CohorteTicket,
  CohorteTicketRun,
  CohorteTicketsData,
} from '../../contract/cohorte-native-v4';

/** A confirmation prints a handful of lines; keep the tail (the prompt and the verdict live there). */
export const MAX_CONFIRM_OUTPUT = 16 * 1024;

export function appendBounded(prev: string, chunk: string): string {
  const next = prev + chunk;
  return next.length > MAX_CONFIRM_OUTPUT ? next.slice(next.length - MAX_CONFIRM_OUTPUT) : next;
}

export interface CohortePollError {
  code: string;
  message: string;
  retryInMs: number;
  at: number;
}

export interface CohorteRootState {
  tickets: CohorteTicket[];
  features: Record<string, CohorteFeatureState>;
  health: CohorteHealth | null;
  metrics: CohorteMetrics | null;
  pollError: CohortePollError | null;
  /** `cohorte run`, newest first. */
  runs: CohorteTicketRun[];
  /** Where the project's tickets live; null until the core has read it. */
  provider: CohorteTicketsData['provider'];
  /** true once a snapshot (event or hydrate) landed. */
  loaded: boolean;
}

/** The one open confirmation per root (FR-14). Raw PTY text; strip ANSI at render over the whole of it. */
export interface CohorteConfirm {
  confirmId: string;
  root: string;
  ticket: string;
  decision: CohortePersonDecision;
  command: string;
  output: string;
  exitCode: number | null;
  startedAt: number;
  /** the user has submitted typed text at least once */
  submitted: boolean;
}

const emptyRoot = (): CohorteRootState => ({ tickets: [], features: {}, health: null, metrics: null, pollError: null, runs: [], provider: null, loaded: false });

export const draftKey = (root: string, ticket: string): string => `${root}\u0000${ticket}`;

interface PendingConfirm {
  output: string;
  exitCode: number | null;
  /** when the first event for this id arrived */
  at: number;
}

/** Early events wait for `cohorte_confirm_start` to resolve — a round-trip, not a session. */
export const PENDING_CONFIRM_TTL_MS = 30_000;
/** One confirmation per root, so a handful of ids in flight is already generous. */
export const PENDING_CONFIRM_MAX = 8;

/** The buffer with `id` patched in, minus OTHER ids that are too old, then capped (oldest dropped first). */
function bufferEarly(all: Record<string, PendingConfirm>, id: string, patch: (p: PendingConfirm) => PendingConfirm): Record<string, PendingConfirm> {
  const now = Date.now();
  const live = Object.entries(all).filter(([k, p]) => k !== id && now - p.at <= PENDING_CONFIRM_TTL_MS);
  const prev = all[id] ?? { output: '', exitCode: null, at: now };
  live.sort((a, b) => a[1].at - b[1].at);
  const kept = live.slice(Math.max(0, live.length - (PENDING_CONFIRM_MAX - 1)));
  return { ...Object.fromEntries(kept), [id]: patch(prev) };
}

/** Closed confirmation ids remembered so their late events are dropped; one root holds one at a time. */
export const DISMISSED_MAX = 32;

/** `dismissed` plus `id`, keeping only the newest DISMISSED_MAX (insertion order — ids are non-numeric). */
function rememberDismissed(all: Record<string, true>, id: string): Record<string, true> {
  const ids = [...Object.keys(all).filter((k) => k !== id), id];
  return Object.fromEntries(ids.slice(Math.max(0, ids.length - DISMISSED_MAX)).map((k) => [k, true as const]));
}

/** What the actions menu (FR-37) was opened for: the folder a launched session starts in and, when detected, its Cohorte root. */
export interface CohorteMenuContext {
  cwd: string;
  root: string | null;
  projectId?: string;
  accountId?: string;
}

export interface CohorteStoreState {
  /** Detection per start directory (a project root or a session cwd). */
  detections: Record<string, CohorteDetection>;
  roots: Record<string, CohorteRootState>;
  /** Reply drafts keyed by root+ticket — survive a tab switch, not a restart (§6). */
  drafts: Record<string, string>;
  /** In-flight relayed action per root+ticket. */
  busy: Record<string, boolean>;
  confirms: Record<string, CohorteConfirm>;
  /** Output that arrived before `cohorte_confirm_start` resolved, by id. */
  pendingConfirm: Record<string, PendingConfirm>;
  /** Confirmations the user closed or cancelled: late events for them are dropped. */
  dismissed: Record<string, true>;
  /** The actions menu, open when non-null. */
  menu: CohorteMenuContext | null;
  /**
   * cohorte-drive-control: pauses Cohorte answered `requested` and that have not applied yet, by
   * root+ticket. FALLBACK only — the status document's `control` wins when it has the key
   * (`pendingControl`); a list- or action-derived state lacks it, and then the control's own reply is all there is.
   * Memory only, gone when the feature leaves `autopilot` or after a withdraw.
   */
  pausePending: Record<string, true>;

  applyEvent: (e: CohorteEvent) => void;
  setDetection: (startDir: string, d: CohorteDetection) => void;
  hydrate: (root: string, data: CohorteTicketsData) => void;
  setHealth: (root: string, h: CohorteHealth) => void;
  setMetrics: (root: string, m: CohorteMetrics) => void;
  setDraft: (key: string, text: string) => void;
  setBusy: (key: string, busy: boolean) => void;
  setPausePending: (root: string, ticket: string, pending: boolean) => void;
  beginConfirm: (c: Omit<CohorteConfirm, 'output' | 'exitCode' | 'submitted'>) => void;
  markSubmitted: (root: string) => void;
  closeConfirm: (root: string) => void;
  openMenu: (ctx: CohorteMenuContext) => void;
  closeMenu: () => void;
}

function withRoot(s: CohorteStoreState, root: string, patch: (r: CohorteRootState) => Partial<CohorteRootState>) {
  const cur = s.roots[root] ?? emptyRoot();
  return { roots: { ...s.roots, [root]: { ...cur, ...patch(cur) } } };
}

function upsertTicket(list: CohorteTicket[], t: CohorteTicket): CohorteTicket[] {
  const i = list.findIndex((x) => x.id === t.id);
  if (i < 0) return [...list, t];
  const next = list.slice();
  next[i] = t;
  return next;
}

/** `pausePending` minus the entries of `root` whose feature is not (or no longer) in `autopilot`. */
function prunePending(
  pending: Record<string, true>,
  root: string,
  inAutopilot: (ticket: string) => boolean,
): Record<string, true> {
  const prefix = draftKey(root, '');
  let changed = false;
  const next: Record<string, true> = {};
  for (const k of Object.keys(pending)) {
    if (k.startsWith(prefix) && !inAutopilot(k.slice(prefix.length))) changed = true;
    else next[k] = true;
  }
  return changed ? next : pending;
}

function confirmFor(s: CohorteStoreState, confirmId: string): CohorteConfirm | null {
  return Object.values(s.confirms).find((c) => c.confirmId === confirmId) ?? null;
}

export const useCohorteStore = create<CohorteStoreState>()((set) => ({
  detections: {},
  roots: {},
  drafts: {},
  busy: {},
  confirms: {},
  pendingConfirm: {},
  dismissed: {},
  menu: null,
  pausePending: {},

  applyEvent: (e) =>
    set((s) => {
      switch (e.type) {
        case 'detection': {
          const patch: Partial<CohorteStoreState> = { detections: { ...s.detections, [e.startDir]: e.detection } };
          if (e.detection.state === 'detected' && e.detection.root && !s.roots[e.detection.root]) {
            patch.roots = { ...s.roots, [e.detection.root]: emptyRoot() };
          }
          return patch;
        }
        case 'snapshot':
          return {
            ...withRoot(s, e.root, () => ({ tickets: e.tickets, features: e.features, provider: e.provider, pollError: null, loaded: true })),
            pausePending: prunePending(s.pausePending, e.root, (t) => e.features[t]?.feature.phase === 'autopilot'),
          };
        case 'runs.changed':
          return withRoot(s, e.root, () => ({ runs: e.runs }));
        case 'ticket.changed':
          return withRoot(s, e.root, (r) => ({ tickets: upsertTicket(r.tickets, e.ticket), pollError: null }));
        case 'ticket.removed':
          return {
            ...withRoot(s, e.root, (r) => {
              const features = { ...r.features };
              delete features[e.ticketId];
              return { tickets: r.tickets.filter((t) => t.id !== e.ticketId), features };
            }),
            pausePending: prunePending(s.pausePending, e.root, (t) => t !== e.ticketId),
          };
        case 'feature.changed':
          return {
            ...withRoot(s, e.root, (r) => ({ features: { ...r.features, [e.state.feature.id]: e.state }, pollError: null })),
            pausePending: prunePending(s.pausePending, e.root, (t) => t !== e.state.feature.id || e.state.feature.phase === 'autopilot'),
          };
        case 'health.changed':
          return withRoot(s, e.root, () => ({ health: e.health }));
        case 'poll.error':
          return withRoot(s, e.root, () => ({ pollError: { ...e.error, retryInMs: e.retryInMs, at: Date.now() } }));
        case 'confirm.output': {
          if (s.dismissed[e.confirmId]) return {};
          const open = confirmFor(s, e.confirmId);
          if (open) {
            return { confirms: { ...s.confirms, [open.root]: { ...open, output: appendBounded(open.output, e.chunk) } } };
          }
          return { pendingConfirm: bufferEarly(s.pendingConfirm, e.confirmId, (p) => ({ ...p, output: appendBounded(p.output, e.chunk) })) };
        }
        case 'confirm.exited': {
          if (s.dismissed[e.confirmId]) return {};
          const open = confirmFor(s, e.confirmId);
          if (open) {
            const confirms = { ...s.confirms, [open.root]: { ...open, exitCode: e.exitCode } };
            // A decision that carried the reply box's words (CP2 reframe) spent them once Cohorte took it.
            const key = draftKey(open.root, open.ticket);
            if (e.exitCode !== 0 || !('note' in open.decision) || !(key in s.drafts)) return { confirms };
            const drafts = { ...s.drafts };
            delete drafts[key];
            return { confirms, drafts };
          }
          return { pendingConfirm: bufferEarly(s.pendingConfirm, e.confirmId, (p) => ({ ...p, exitCode: e.exitCode })) };
        }
      }
    }),

  setDetection: (startDir, d) => set((s) => ({ detections: { ...s.detections, [startDir]: d } })),
  hydrate: (root, data) =>
    set((s) => {
      // Events that already landed are newer than this read: keep them. A snapshot carries no runs.
      const cur = s.roots[root];
      const runs = cur && cur.runs.length > 0 ? cur.runs : data.runs;
      if (cur?.loaded) return withRoot(s, root, () => ({ runs }));
      return withRoot(s, root, () => ({ tickets: data.tickets, features: data.features, provider: data.provider, runs, loaded: true }));
    }),
  setHealth: (root, health) => set((s) => withRoot(s, root, () => ({ health }))),
  setMetrics: (root, metrics) => set((s) => withRoot(s, root, () => ({ metrics }))),
  setDraft: (key, text) =>
    set((s) => {
      if (text === '') {
        if (!(key in s.drafts)) return {};
        const drafts = { ...s.drafts };
        delete drafts[key];
        return { drafts };
      }
      return { drafts: { ...s.drafts, [key]: text } };
    }),
  setBusy: (key, busy) =>
    set((s) => {
      if (busy) return { busy: { ...s.busy, [key]: true } };
      if (!(key in s.busy)) return {};
      const next = { ...s.busy };
      delete next[key];
      return { busy: next };
    }),

  setPausePending: (root, ticket, pending) =>
    set((s) => {
      const key = draftKey(root, ticket);
      if (pending) return s.pausePending[key] ? {} : { pausePending: { ...s.pausePending, [key]: true } };
      if (!(key in s.pausePending)) return {};
      const next = { ...s.pausePending };
      delete next[key];
      return { pausePending: next };
    }),

  beginConfirm: (c) =>
    set((s) => {
      // Ids are unique, so whatever was buffered under this one is its own output, however old.
      const pending = s.pendingConfirm[c.confirmId];
      const rest = { ...s.pendingConfirm };
      delete rest[c.confirmId];
      return {
        confirms: {
          ...s.confirms,
          [c.root]: { ...c, output: pending?.output ?? '', exitCode: pending?.exitCode ?? null, submitted: false },
        },
        pendingConfirm: rest,
      };
    }),
  markSubmitted: (root) =>
    set((s) => (s.confirms[root] ? { confirms: { ...s.confirms, [root]: { ...s.confirms[root], submitted: true } } } : {})),
  openMenu: (menu) => set({ menu }),
  closeMenu: () => set({ menu: null }),
  closeConfirm: (root) =>
    set((s) => {
      const open = s.confirms[root];
      if (!open) return {};
      const confirms = { ...s.confirms };
      delete confirms[root];
      return { confirms, dismissed: rememberDismissed(s.dismissed, open.confirmId) };
    }),
}));

// ---------- selectors ----------

/** The roots the core has detected (cohorte tab ids resolve against these). */
export function detectedRoots(s: Pick<CohorteStoreState, 'detections'>): string[] {
  const out = new Set<string>();
  for (const d of Object.values(s.detections)) if (d.state === 'detected' && d.root) out.add(d.root);
  return [...out];
}

export function featureStates(r: CohorteRootState | undefined): CohorteFeatureState[] {
  return r ? Object.values(r.features) : [];
}
