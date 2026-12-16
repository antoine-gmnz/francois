// jira-cohorte-bridge FR-1, FR-7–FR-10 (JI-9, FRAN-36) — the picker's *Through cohorte* state:
// the offer for the selected ticket, its link (if cohorte already has it), the draft preview, and
// the filing run. The rules are in through-cohorte.ts; this hook only reads the stores, calls the
// core, and waits on the confirmation strip.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppError, SessionMeta, TicketRef } from '../../../contract/common';
import type { CohorteFeatureState, CohorteTicket } from '../../../contract/cohorte-native-v4';
import type { CohorteDraftData, JiraCohorteTable } from '../../../contract/jira-cohorte-bridge';
import type { JiraTicketDetail } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { cohorteAct, jiraCohorteDraft, jiraCohorteHost } from '../../lib/api';
import { cohorteTitle, expectedCohorteId, findCohorteTicket } from '../../lib/cohorte-jira-link';
import { useCohorteStore } from '../../lib/cohorteStore';
import { optionsOfTicket } from '../../lib/jira-resolve';
import { useJiraStore } from '../../lib/jiraStore';
import { startConfirm } from '../cohorte/actions';
import { detectDir } from '../cohorte/cohorteFeed';
import { sessionRoot } from '../cohorte/linkage';
import { linksSession } from '../cohorte/ticket-link';
import { useTicketLink } from '../cohorte/useTicketLink';
import { tableOf } from './cohorte-settings';
import { bridgeOffer, cohorteReading, defaultWorkMode, drivesTicket, fileThroughCohorte, filingBlocker, filingView, pullInstead, type BridgeOffer, type FilingResult, type FilingStep, type WorkMode } from './through-cohorte';
import { ticketRef, type JiraSegmentState } from './ticket-picker';

/**
 * Resolves when the confirmation `confirmId` on `root` ends: `ok` only on exit 0. A strip closed
 * before its PTY exited (Cancel, Esc, the modal going away) is a refusal — nothing ran.
 */
export function awaitConfirmExit(root: string, confirmId: string): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    let done = false;
    let unsub: () => void = () => {};
    const check = (): void => {
      if (done) return;
      const c = useCohorteStore.getState().confirms[root];
      if (!c || c.confirmId !== confirmId) {
        done = true;
        unsub();
        resolve({ ok: false });
      } else if (c.exitCode !== null) {
        done = true;
        unsub();
        resolve({ ok: c.exitCode === 0 });
      }
    };
    unsub = useCohorteStore.subscribe(check);
    check();
  });
}

export interface LinkedCohorte {
  ticket: CohorteTicket;
  state: CohorteFeatureState | undefined;
  others: string[];
  active: boolean;
}

/** FR-3 for one Jira key against a project's cohorte root, from the cohorte store. */
export function useLinkedCohorte(key: string | null, root: string | null): LinkedCohorte | null {
  const rootState = useCohorteStore((s) => (root ? s.roots[root] : undefined));
  return useMemo(() => {
    if (!key || !rootState) return null;
    const found = findCohorteTicket(key, rootState.tickets);
    if (!found) return null;
    const state = rootState.features[found.ticket.id] ?? Object.values(rootState.features).find((f) => f.feature.ticketId === found.ticket.id);
    return { ticket: found.ticket, state, others: found.others, active: drivesTicket(found.ticket, state) };
  }, [key, rootState]);
}

/**
 * FR-10 for a session working a ticket: the active cohorte link of its ticket, when the bridge is
 * on and the session's folder has cohorte detected — then Hand back is replaced by
 * **Open in the cohorte view**. Null otherwise (jira-tickets unchanged).
 */
export function useCohorteDrives(session: Pick<SessionMeta, 'cwd' | 'ticket'>): { root: string; linked: LinkedCohorte } | 'reading' | null {
  const jiraOn = useJiraStore((s) => s.settings?.enabled ?? false);
  const bridge = useJiraStore((s) => s.cohorte);
  const link = useTicketLink();
  const root = useCohorteStore((s) => sessionRoot(session, s.detections));
  const loaded = useCohorteStore((s) => (root ? s.roots[root]?.loaded : undefined));
  const linked = useLinkedCohorte(linksSession(link, root, session) ? (session.ticket?.key ?? null) : null, root);
  if (cohorteReading(jiraOn, bridge, session.ticket?.key ?? null, root, loaded)) return 'reading';
  return root && linked?.active ? { root, linked } : null;
}

/**
 * FR-19 for a session working a ticket: its cohorte link whether or not cohorte still drives it
 * (a merged ticket keeps its checkpoints view), when Jira and the bridge are on and the
 * session's folder has cohorte detected. Null otherwise — and for a ticket cohorte rejected or
 * abandoned, whose checkpoints would never be passed: the Ticket tab is then jira-tickets' again.
 */
export function useCohorteLink(session: Pick<SessionMeta, 'cwd' | 'ticket'>): { root: string; linked: LinkedCohorte } | null {
  const link = useTicketLink();
  const root = useCohorteStore((s) => sessionRoot(session, s.detections));
  const linked = useLinkedCohorte(linksSession(link, root, session) ? (session.ticket?.key ?? null) : null, root);
  if (!root || !linked || linked.ticket.status === 'rejected' || linked.state?.feature.phase === 'abandoned') return null;
  return { root, linked };
}

/** The stage table a ticket is mirrored with: its own account's (jira-multi-account FR-52). */
export function useTicketTable(ticket: Pick<TicketRef, 'site' | 'key'>): JiraCohorteTable | null {
  const { site, key } = ticket;
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const bridge = useJiraStore((s) => s.cohorte);
  return useMemo(() => bridge && settings && tableOf(bridge, optionsOfTicket(settings, connections, { site, key }).connectionId), [bridge, settings, connections, site, key]);
}

/**
 * The bridge offer for a ticket in a project (FR-1), detecting its root on first need. None when the
 * root cannot say the key is this ticket's (jira-multi-account FR-49): the core would refuse it.
 */
export function useBridgeOffer(segment: JiraSegmentState, project: ProjectMeta | null, ticket: Pick<TicketRef, 'site' | 'key'> | null): BridgeOffer | null {
  const bridge = useJiraStore((s) => s.cohorte);
  const detection = useCohorteStore((s) => (project ? s.detections[project.root] : undefined));
  useEffect(() => {
    if (project?.rootExists) void detectDir(project.root);
  }, [project?.root, project?.rootExists]);
  const link = useTicketLink();
  const offer = ticket ? bridgeOffer(segment, bridge, detection, ticket.key) : null;
  return offer && ticket && link?.(offer.root, ticket) ? offer : null;
}

export type DraftState = { phase: 'idle' } | { phase: 'loading' } | { phase: 'ok'; data: CohorteDraftData } | { phase: 'error'; error: AppError };

export interface ThroughCohorte {
  offer: BridgeOffer | null;
  linked: LinkedCohorte | null;
  mode: WorkMode;
  setMode: (m: WorkMode) => void;
  /** Cohorte keeps this project's tickets in Jira itself and is too old to link one: why it cannot be filed, in one line. */
  pull: string | null;
  /** Through cohorte is chosen and the ticket is not linked yet: ⌘⏎ files it. */
  filing: boolean;
  draft: DraftState;
  title: string;
  expectedId: string;
  /** Cohorte would refuse the ticket as it is: why, in one line. Nothing is sent. */
  blocked: string | null;
  step: FilingStep | null;
  /** FR-23: the CP0 strip is part of the filing (default on). */
  todoCountsAsValidated: boolean;
  result: Extract<FilingResult, { ok: false }> | null;
  run: () => Promise<SessionMeta | null>;
}

export function useThroughCohorte(segment: JiraSegmentState, ticket: JiraTicketDetail | null, project: ProjectMeta | null, sessionName: string): ThroughCohorte {
  const key = ticket?.key ?? null;
  const offer = useBridgeOffer(segment, project, ticket);
  const site = ticket?.site;
  const linkedNow = useLinkedCohorte(offer ? key : null, offer?.root ?? null);
  const bridge = useJiraStore((s) => s.cohorte);
  const [mode, setMode] = useState<WorkMode>('session');
  const [draft, setDraft] = useState<DraftState>({ phase: 'idle' });
  const [step, setStep] = useState<FilingStep | null>(null);
  const [result, setResult] = useState<Extract<FilingResult, { ok: false }> | null>(null);
  const provider = useCohorteStore((s) => (offer ? s.roots[offer.root]?.provider : null));
  const pull = offer && key ? pullInstead(provider, offer.version, key) : null;
  // What can be filed: an already linked ticket still shows its line when nothing can.
  const fileable = pull ? null : offer;
  const offered = fileable !== null;
  // The run is latched (filingView): `running` re-renders, the ref closes the double-⌘⏎ window.
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  // The modal can go away mid-run (backdrop click): then nothing is taken or hosted.
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  // A new ticket (or an offer appearing) resets the choice to Settings' default (FR-23).
  useEffect(() => {
    setMode(defaultWorkMode(fileable, bridge));
    setResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, offered]);

  const { filing, linked } = filingView(fileable, linkedNow, mode, running);
  useEffect(() => {
    if (!filing || !key || !site || !offer) {
      setDraft({ phase: 'idle' });
      return;
    }
    let live = true;
    setDraft({ phase: 'loading' });
    void jiraCohorteDraft({ site, key, root: offer.root })
      .catch((e: unknown) => ({ ok: false as const, error: { code: 'INTERNAL', message: String(e) } as AppError }))
      .then((r) => {
        if (live) setDraft(r.ok ? { phase: 'ok', data: r.data } : { phase: 'error', error: r.error });
      });
    return () => {
      live = false;
    };
  }, [filing, site, key, offer?.root]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocked = draft.phase === 'ok' ? filingBlocker(draft.data) : null;
  const title = key ? cohorteTitle(key, sessionName) : '';
  const run = async (): Promise<SessionMeta | null> => {
    if (!filing || !ticket || !offer || draft.phase !== 'ok' || blocked || runningRef.current) return null;
    runningRef.current = true;
    setRunning(true);
    const root = offer.root;
    const action = { ...draft.data.action, title };
    const gone = { ok: false as const, error: { code: 'INTERNAL', message: 'The New task window was closed.' } as AppError };
    setResult(null);
    const r = await fileThroughCohorte(ticket.key, bridge?.todoCountsAsValidated ?? true, {
      onStep: setStep,
      create: () => cohorteAct({ root, action }),
      confirmBacklog: async (id) => {
        if (!alive.current) return { ok: false };
        const e = await startConfirm(root, { kind: 'cp0', ticket: id, to: 'backlog' });
        if (e) return { ok: false, message: e.message };
        const open = useCohorteStore.getState().confirms[root];
        if (!open || open.ticket !== id) return { ok: false };
        return awaitConfirmExit(root, open.confirmId);
      },
      take: async (id) => (alive.current ? cohorteAct({ root, action: { verb: 'take', ticket: id } }) : gone),
      host: async (id) => (alive.current ? jiraCohorteHost({ ticket: ticketRef(ticket), root, cohorteId: id, sessionName: sessionName.trim() }) : gone),
    }).catch((e: unknown): FilingResult => ({ ok: false, step: 'create', message: e instanceof Error ? e.message : String(e) }));
    runningRef.current = false;
    if (!alive.current) return null;
    setStep(null);
    setRunning(false);
    if (r.ok) return r.session;
    setResult(r);
    return null;
  };

  return {
    offer,
    linked,
    pull,
    mode,
    setMode,
    filing,
    draft,
    title,
    expectedId: expectedCohorteId(title),
    blocked,
    step,
    todoCountsAsValidated: bridge?.todoCountsAsValidated ?? true,
    result,
    run,
  };
}
