// jira-tickets §6 — the frontend mirror of the core's Jira state: the connection probe and the
// saved settings. A STANDALONE store (the cohorteStore precedent): nothing about Jira belongs on
// the app store. JI-3 (FRAN-30) owns connection + settings; later steps add TicketWork and the
// last list's count. Memory only — `jira.json` in the core is the one persisted copy (FR-7).

import { create } from 'zustand';
import type { AppError, Result, SessionId, TicketIdentity, TicketRef } from '../../contract/common';
import type { ProjectId } from '../../contract/projects';
import type { JiraConnectInput, JiraConnection, JiraConnectionId, JiraEvent, JiraProjectRef, JiraSettings, JiraWriteResult, TicketWork } from '../../contract/jira-tickets';
import type { Cp4State, JiraCohorteSettings, StageGroup } from '../../contract/jira-cohorte-bridge';
import { jiraCohorteSettings, jiraConnect, jiraCp4Proposals, jiraProjects, jiraRemoveConnection, jiraSaveCohorteSettings, jiraSaveSettings, jiraSettings, jiraStatus, jiraWork, onJiraEvent } from './api';
import { withReading, withStatus } from './jira-connections';
import { handedOver, tableHandedOver } from './jira-resolve';
import { identityOf, identityUid, refUid } from './ticket-uid';

/** FR-27: where a session's last report request stands. */
export type ReportState =
  | { state: 'pending' }
  | { state: 'done'; count: number }
  | { state: 'failed'; reason: 'busy' | 'noBlock' | 'malformed' };

export interface JiraStoreState {
  /** jira-multi-account §6: every connection, in registry order. Null until known; `[]` = no account. */
  connections: JiraConnection[] | null;
  /** Why the last read of the settings or of the connections failed; null once they were read. */
  readError: AppError | null;
  /** Removed in this app run: a late answer never brings one back (ids are not reused). */
  removedConnections: readonly JiraConnectionId[];
  /** The Jira projects each account sees, once read (`loadJiraProjects`): their names, and what can be mapped. */
  jiraProjects: Readonly<Record<JiraConnectionId, readonly JiraProjectRef[]>>;
  /** Null until hydrated. */
  settings: JiraSettings | null;
  /** jira-cohorte-bridge FR-22/FR-23 — `jira.json` › `cohorte`; null until hydrated (the bridge stays off). */
  cohorte: JiraCohorteSettings | null;
  setCohorte: (c: JiraCohorteSettings) => void;
  /**
   * jira-tickets §10.4: the row count of the last list fetched in this app run (New task's
   * picker) per project scope (`listScope`), for the roster footer (JI-6). Memory only; a scope
   * has no entry until its list arrived.
   */
  lastListCounts: Readonly<Record<string, number>>;
  /** FR-20: the ticket work records by `ticketUid` — hydrated by `jira_work`, updated by `work.update`. */
  work: Readonly<Record<string, TicketWork>>;
  /** FR-27: the last *Ask for evidence* per session — memory only, for the tab's one-line notice. */
  reports: Readonly<Record<string, ReportState>>;
  /**
   * FR-37 (JI-8): the hand-back draft each session last reported (`report.handBackDraft`), or why
   * its report failed. The Hand back modal reads it; memory only.
   */
  handBackDrafts: Record<SessionId, HandBackDraft>;
  /**
   * jira-cohorte-bridge FR-14 (JI-10): the mirror's last action per `ticketUid` (`mirror` event) —
   * the stage group it acted on and each write done / skipped / failed. Memory only.
   */
  mirror: Readonly<Record<string, MirrorState>>;
  /**
   * jira-cohorte-bridge FR-20 (JI-11): the CP4 watch's reading per `ticketUid` — a held proposal,
   * or a move by someone else (`otherMove`). Filled by `jira_cp4_proposals` once, then kept by the
   * `cp4.proposal` event. Memory only (the core re-derives it after a restart).
   */
  cp4: Readonly<Record<string, Cp4State>>;
  /** The initial fetch: fills what no event has set yet (an event is always the fresher reading). */
  hydrateCp4: (list: readonly Cp4State[]) => void;
  clearHandBackDraft: (sessionId: SessionId) => void;
  setConnection: (c: JiraConnection) => void;
  setConnections: (answer: readonly JiraConnection[]) => void;
  removeConnection: (id: JiraConnectionId) => void;
  setWork: (w: TicketWork) => void;
  markReportPending: (sessionId: string) => void;
  setSettings: (s: JiraSettings) => void;
  setLastListCount: (projectId: ProjectId | null, n: number) => void;
  applyEvent: (e: JiraEvent) => void;
}

export interface MirrorState {
  group: StageGroup;
  writes: JiraWriteResult[];
}

export type HandBackDraft = { text: string; at: number } | { failed: 'busy' | 'noBlock' | 'malformed'; at: number };

/** The `lastListCounts` key of a project scope; null = All projects. */
export const listScope = (projectId: ProjectId | null): string => projectId ?? '*';

export const useJiraStore = create<JiraStoreState>((set, get) => ({
  connections: null,
  readError: null,
  removedConnections: [],
  jiraProjects: {},
  settings: null,
  cohorte: null,
  setCohorte: (cohorte) => set({ cohorte }),
  lastListCounts: {},
  work: {},
  reports: {},
  setWork: (w) => set((s) => ({ work: { ...s.work, [identityUid(w)]: w } })),
  markReportPending: (sessionId) => set((s) => ({ reports: { ...s.reports, [sessionId]: { state: 'pending' } } })),
  handBackDrafts: {},
  mirror: {},
  cp4: {},
  hydrateCp4: (list) =>
    set((s) => {
      const fetched: Record<string, Cp4State> = {};
      for (const c of Array.isArray(list) ? list : []) if (c.proposal || c.otherMove) fetched[identityUid(c)] = c;
      return { cp4: { ...fetched, ...s.cp4 } };
    }),
  clearHandBackDraft: (sessionId) =>
    set((s) => {
      const { [sessionId]: _gone, ...rest } = s.handBackDrafts;
      return { handBackDrafts: rest };
    }),
  setConnection: (c) => set((s) => (s.removedConnections.includes(c.id) ? s : { connections: withReading(s.connections, c) })),
  setConnections: (answer) => set((s) => ({ connections: withStatus(s.connections, answer, s.removedConnections), readError: null })),
  removeConnection: (id) =>
    set((s) => ({
      connections: s.connections?.filter((c) => c.id !== id) ?? null,
      removedConnections: [...s.removedConnections, id],
      // jira-multi-account FR-22: the core deleted its mappings and options with it.
      settings: s.settings && {
        ...s.settings,
        mappings: s.settings.mappings.filter((m) => m.connectionId !== id),
        connections: s.settings.connections.filter((o) => o.connectionId !== id),
      },
      // jira-multi-account FR-52: and its stage table.
      cohorte: s.cohorte && { ...s.cohorte, tables: s.cohorte.tables.filter((t) => t.connectionId !== id) },
    })),
  setLastListCount: (projectId, n) => set((s) => ({ lastListCounts: { ...s.lastListCounts, [listScope(projectId)]: n } })),
  setSettings: (settings) => set({ settings }),
  applyEvent: (e) => {
    if (e.type === 'connection') get().setConnection(e.connection);
    else if (e.type === 'connection.removed') get().removeConnection(e.connectionId);
    else if (e.type === 'work.update') get().setWork(e.work);
    else if (e.type === 'report') {
      set((s) => ({ reports: { ...s.reports, [e.sessionId]: { state: 'done', count: e.proposals.length } } }));
      if (e.handBackDraft !== undefined) {
        const draft: HandBackDraft = { text: e.handBackDraft, at: Date.now() };
        set((s) => ({ handBackDrafts: { ...s.handBackDrafts, [e.sessionId]: draft } }));
      }
    } else if (e.type === 'mirror') {
      const m: MirrorState = { group: e.group, writes: e.writes };
      set((s) => ({ mirror: { ...s.mirror, [identityUid(e)]: m } }));
    } else if (e.type === 'cp4.proposal') {
      const uid = identityUid(e);
      set((s) => {
        const { [uid]: prev, ...rest } = s.cp4;
        if (!e.proposal && !e.otherMove) return { cp4: rest };
        // `key` is additive on the event (JI-11): fall back to the one already known for the ticket.
        const key = e.proposal?.key ?? e.key ?? prev?.key ?? s.work[uid]?.key ?? '';
        const next: Cp4State = { site: e.site ?? '', ticketId: e.ticketId, key, proposal: e.proposal, ...(e.otherMove ? { otherMove: e.otherMove } : {}) };
        return { cp4: { ...rest, [uid]: next } };
      });
    } else if (e.type === 'report.failed') {
      const draft: HandBackDraft = { failed: e.reason, at: Date.now() };
      set((s) => ({
        reports: { ...s.reports, [e.sessionId]: { state: 'failed', reason: e.reason } },
        handBackDrafts: { ...s.handBackDrafts, [e.sessionId]: draft },
      }));
    }
  },
}));

/**
 * §6: the tickets whose work record should be read — every distinct `ticketUid` among the
 * sessions that is neither in the store nor already asked for. Records the ask (memory only), so
 * each ticket is read once per app run; later changes arrive as `work.update`.
 */
export function ticketsToHydrate(
  sessions: readonly { ticket?: Pick<TicketRef, 'site' | 'id'> }[],
  work: Readonly<Record<string, unknown>>,
  asked: Set<string>,
): TicketIdentity[] {
  const out: TicketIdentity[] = [];
  for (const { ticket } of sessions) {
    if (!ticket) continue;
    const uid = refUid(ticket);
    if (uid in work || asked.has(uid)) continue;
    asked.add(uid);
    out.push(identityOf(ticket));
  }
  return out;
}

const askedWork = new Set<string>();

/** Reads the work records the roster / header / tab badge need (`jira_work` is local: no Jira call). */
export function hydrateTicketWork(sessions: readonly { ticket?: Pick<TicketRef, 'site' | 'id'> }[]): void {
  for (const ticket of ticketsToHydrate(sessions, useJiraStore.getState().work, askedWork)) {
    void jiraWork(ticket)
      .then((r) => {
        if (r.ok) useJiraStore.getState().setWork(r.data);
      })
      .catch(() => {});
  }
}

/** Settings › Jira's nav count (FR-6): the number of mappings. */
export function mappingCount(s: JiraStoreState): number {
  return s.settings?.mappings.length ?? 0;
}

/**
 * FR-11b: every Jira surface (segment, roster footer, Ticket tab writes, bridge) reads this —
 * false while unhydrated, so nothing Jira-shaped flashes before the settings are known.
 */
export function jiraEnabled(s: JiraStoreState): boolean {
  return s.settings?.enabled ?? false;
}

/**
 * One-shot reads: the settings, then — only when Jira is on — the connections (FR-11b: turned
 * off, no Jira call is made). Failures leave what was read before and say why in `readError`.
 * Resolves whether the connections arrived; one still `checking` reports by event.
 */
export async function hydrateJira(): Promise<boolean> {
  const settings = await jiraSettings().catch(() => null);
  if (settings?.ok) useJiraStore.getState().setSettings(settings.data);
  else useJiraStore.setState({ readError: errorOf(settings) });
  if (!(useJiraStore.getState().settings?.enabled ?? false)) return false;
  void jiraCohorteSettings()
    .then((r) => {
      if (r.ok) useJiraStore.getState().setCohorte(r.data);
    })
    .catch(() => {});
  const status = await jiraStatus().catch(() => null);
  if (status?.ok) useJiraStore.getState().setConnections(status.data);
  else useJiraStore.setState({ readError: errorOf(status) });
  return status?.ok ?? false;
}

function errorOf(r: Result<unknown> | null): AppError {
  return r && !r.ok ? r.error : { code: 'INTERNAL', message: 'Could not reach the core.' };
}

/** Reads the Jira projects one account sees. A failure leaves what was read before. */
export async function loadJiraProjects(id: JiraConnectionId): Promise<void> {
  const r = await jiraProjects(id).catch(() => null);
  if (r?.ok) useJiraStore.setState((s) => ({ jiraProjects: { ...s.jiraProjects, [id]: r.data } }));
}

/**
 * jira-multi-account FR-36: adds an account, or replaces the token of the one named (or already
 * known: FR-3). No other account moves. The only one gets the mappings saved before it (FR-28),
 * so the settings are read again.
 */
export async function connectAccount(input: JiraConnectInput): Promise<Result<JiraConnection>> {
  const r = await jiraConnect(input);
  if (!r.ok) return r;
  useJiraStore.getState().setConnection(r.data);
  if (useJiraStore.getState().connections?.length === 1) await rereadSettings();
  return r;
}

/** FR-8, FR-36: forgets an account. One that stopped half-way may have deleted its mappings already. */
export async function removeAccount(id: JiraConnectionId): Promise<Result<null>> {
  const r = await jiraRemoveConnection(id);
  if (r.ok) useJiraStore.getState().removeConnection(id);
  else await rereadSettings();
  return r;
}

async function rereadSettings(): Promise<void> {
  const r = await jiraSettings().catch(() => null);
  if (r?.ok) useJiraStore.getState().setSettings(r.data);
}

/**
 * jira-multi-account FR-11: Connect on a page that shows one account. The core keeps the other
 * accounts; this page has nowhere to show a second, so connecting another site or email replaces
 * the first one, as it always did: the mappings, the options and the stage table are saved under the new account,
 * then the first is removed. The first is read from the core, not from what is on screen.
 */
export async function connectReplacingFirst(input: JiraConnectInput): Promise<Result<JiraConnection>> {
  const status = await jiraStatus();
  if (!status.ok) return status;
  const first = status.data[0];
  const connected = await jiraConnect(input);
  if (!connected.ok) return connected;
  const store = useJiraStore.getState();
  store.setConnection(connected.data);
  if (first?.id === connected.data.id) return connected;

  const settings = await jiraSettings();
  if (!settings.ok) return settings;
  // Without a first account, the core gave this one the mappings saved before there was any.
  store.setSettings(settings.data);
  if (!first) return connected;
  const saved = await jiraSaveSettings(handedOver(settings.data, first.id, connected.data.id));
  if (!saved.ok) return saved;
  store.setSettings(saved.data);
  const bridge = await jiraCohorteSettings();
  if (!bridge.ok) return bridge;
  if (bridge.data.tables.some((t) => t.connectionId === first.id)) {
    const tables = await jiraSaveCohorteSettings(tableHandedOver(bridge.data, first.id, connected.data.id));
    if (!tables.ok) return tables;
    store.setCohorte(tables.data);
  }
  const removed = await jiraRemoveConnection(first.id);
  if (!removed.ok) return removed;
  store.removeConnection(first.id);
  return connected;
}

let started = false;

/**
 * Idempotent — called once from App's mount effect. The one subscriber to `francois://jira/event`
 * (spec §6: every Jira event goes through one router), plus the settings read the Settings nav's
 * count and FR-11b's gating need. The connection probe (a network call) waits for a surface
 * that shows it.
 */
export function initJiraFeed(onEvent?: (e: JiraEvent, before: JiraStoreState) => void): void {
  if (started) return;
  started = true;
  // `onEvent` (JI-11): what a feature does with an event once the store has it — the CP4
  // notice — through this same subscription, never a second listener. `before` is the store as
  // it was, so a feature can tell a new reading from one it already held.
  void onJiraEvent((e) => {
    const before = useJiraStore.getState();
    before.applyEvent(e);
    onEvent?.(e, before);
  }).catch(() => {});
  void jiraSettings()
    .then((r) => {
      if (!r.ok) return;
      useJiraStore.getState().setSettings(r.data);
      // FR-20: the watch's current reading — FR-11b, never asked with Jira off.
      if (r.data.enabled) return hydrateCp4();
    })
    .catch(() => {});
}

/** `jira_cp4_proposals` once: the proposals held before this window subscribed (a reload). */
export async function hydrateCp4(): Promise<void> {
  const r = await jiraCp4Proposals().catch(() => null);
  if (r?.ok && Array.isArray(r.data)) useJiraStore.getState().hydrateCp4(r.data);
}
