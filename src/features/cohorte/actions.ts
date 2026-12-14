// cohorte-native-v4 — the imperative half: relayed actions (FR-11), the in-card
// confirmation lifecycle (FR-14/FR-32), opening the tabs (FR-33/FR-34) and the
// `/cohorte-*` launcher (FR-37). Each relayed call is exactly one `cohorte_act`.

import type { CohorteAction, CohorteControlOp, CohorteOpenTarget, CohortePersonDecision } from '../../../contract/cohorte-native-v4';
import type { AppError, SessionId, SessionMeta } from '../../../contract/common';
import { cohorteAct, cohorteConfirmCancel, cohorteConfirmStart, cohorteOpen, sessionCreate } from '../../lib/api';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { sendPrompt } from '../../lib/send-prompt';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { replaceRun } from './runs';
import { cohorteTabId } from './tab';
import { actErrorMessage } from './waiting-card';

export const busyKey = (root: string, ticket: string): string => draftKey(root, ticket);

/** Run one relayed verb. Resolves the inline error text, or null on success. */
export async function runRelay(root: string, ticket: string, action: CohorteAction, sessionId?: SessionId): Promise<string | null> {
  const store = useCohorteStore.getState();
  const key = busyKey(root, ticket);
  if (store.busy[key]) return null;
  store.setBusy(key, true);
  try {
    const res = await cohorteAct({ root, ...(sessionId ? { sessionId } : {}), action });
    if (!res.ok) return actErrorMessage(res.error);
    const { feature, ticket: updated } = res.data;
    const s = useCohorteStore.getState();
    if (updated) s.applyEvent({ type: 'ticket.changed', root, ticket: updated });
    if (feature) {
      const prev = s.roots[root]?.features[feature.feature.id]?.waiting.code ?? null;
      s.applyEvent({ type: 'feature.changed', root, state: feature, previousWaiting: prev });
    }
    s.setDraft(key, '');
    return null;
  } catch {
    return 'Could not reach the core.';
  } finally {
    useCohorteStore.getState().setBusy(key, false);
  }
}

/** cohorte-lisible-front FR-16: open the feature's spec or its drive's log. Resolves the inline error text, or null. */
export async function openFile(root: string, ticket: string, target: CohorteOpenTarget): Promise<string | null> {
  try {
    const res = await cohorteOpen({ root, ticket, target });
    return res.ok ? null : `Could not open the ${target}: ${res.error.message}`;
  } catch {
    return `Could not open the ${target}: the core did not answer`;
  }
}

/**
 * cohorte-drive-control: one `cohorte_act` `{verb: 'control'}` — no note, never a PTY (Cohorte relays
 * pause / cancel / resume from a pipe). The reply's state is what the window remembers: `requested`
 * pause → pending; `withdrawn` / `applied` → nothing pending. Resolves the inline error, or null.
 */
export async function runControl(root: string, ticket: string, op: CohorteControlOp, sessionId?: SessionId): Promise<string | null> {
  const store = useCohorteStore.getState();
  const key = busyKey(root, ticket);
  if (store.busy[key]) return null;
  store.setBusy(key, true);
  try {
    const res = await cohorteAct({ root, ...(sessionId ? { sessionId } : {}), action: { verb: 'control', ticket, op } });
    if (!res.ok) return actErrorMessage(res.error);
    const { feature, control } = res.data;
    const s = useCohorteStore.getState();
    if (feature) {
      const prev = s.roots[root]?.features[feature.feature.id]?.waiting.code ?? null;
      s.applyEvent({ type: 'feature.changed', root, state: feature, previousWaiting: prev });
    }
    if (control) {
      const stillRunning = !feature || feature.feature.phase === 'autopilot';
      s.setPausePending(root, ticket, control.action === 'pause' && control.state === 'requested' && stillRunning);
    }
    return null;
  } catch {
    return 'Could not reach the core.';
  } finally {
    useCohorteStore.getState().setBusy(key, false);
  }
}

/** The busy key of a run: never a ticket's (a ticket id has no `:`). */
export const runBusyTicket = (key: string): string => `run:${key}`;

/**
 * cohorte-run: start or continue a run, or pause / cancel / resume it — one `cohorte_act`. A started
 * run shows through `runs.changed`; a control answers with the run after it. Resolves the inline
 * error, or the line that says a control reached nothing, or null.
 */
export async function runTicketRun(root: string, key: string, action: Extract<CohorteAction, { verb: 'run' | 'run-control' }>): Promise<string | null> {
  const store = useCohorteStore.getState();
  const busy = busyKey(root, runBusyTicket(key));
  if (store.busy[busy]) return null;
  store.setBusy(busy, true);
  try {
    const res = await cohorteAct({ root, action });
    if (!res.ok) return actErrorMessage(res.error);
    const { run, applied } = res.data;
    const s = useCohorteStore.getState();
    if (run) s.applyEvent({ type: 'runs.changed', root, runs: replaceRun(s.roots[root]?.runs ?? [], run) });
    return applied && applied.length === 0 ? 'Nothing to do: no ticket of this run is in the autopilot right now.' : null;
  } catch {
    return 'Could not reach the core.';
  } finally {
    useCohorteStore.getState().setBusy(busy, false);
  }
}

// FR-32: one strip per root; a second "…" while one is open focuses the open one.
const stripFocus = new Map<string, () => void>();
export function hasStrip(root: string): boolean {
  return stripFocus.has(root);
}

export function registerStripFocus(root: string, focus: () => void): () => void {
  stripFocus.set(root, focus);
  return () => {
    if (stripFocus.get(root) === focus) stripFocus.delete(root);
  };
}

/** Open the in-card strip for a person-only decision. A second call while one is open focuses the open one. */
export async function startConfirm(root: string, decision: CohortePersonDecision, sessionId?: SessionId): Promise<AppError | null> {
  const store = useCohorteStore.getState();
  const open = store.confirms[root];
  if (open) {
    // A finished confirmation never blocks the next one: its result was shown, replace it.
    if (open.exitCode !== null) store.closeConfirm(root);
    else {
      stripFocus.get(root)?.();
      if (open.ticket === decision.ticket) return null;
      return { code: 'COHORTE_CONFIRM_BUSY', message: `A confirmation for ${open.ticket} is still open — finish or cancel it first.` };
    }
  }
  const res = await cohorteConfirmStart({ root, ...(sessionId ? { sessionId } : {}), decision }).catch(() => null);
  if (!res) return { code: 'INTERNAL', message: 'Could not reach the core.' };
  if (!res.ok) return res.error;
  useCohorteStore.getState().beginConfirm({ confirmId: res.data.confirmId, root, ticket: decision.ticket, decision, command: res.data.command, startedAt: Date.now() });
  return null;
}

/** Cancel / close: kills the PTY if it is still alive, then forgets the strip. Nothing ran. */
export function closeConfirm(root: string): void {
  const open = useCohorteStore.getState().confirms[root];
  if (!open) return;
  if (open.exitCode === null) void cohorteConfirmCancel({ confirmId: open.confirmId }).catch(() => {});
  useCohorteStore.getState().closeConfirm(root);
}

// ---------- tabs ----------

function focusMain(): void {
  useStore.getState().setFocusedPane('main');
}

export function openTickets(root: string): void {
  focusMain();
  useStore.getState().setMainTab(cohorteTabId(root));
}

export function openFeature(root: string, ticket: string): void {
  focusMain();
  useStore.getState().setMainTab(cohorteTabId(root, ticket));
}

export function closeCohorteTab(): void {
  useStore.getState().setMainTab('session');
}

// ---------- the actions menu (FR-37) ----------

/**
 * New session in `cwd` whose first message is `text`, or — `into` — the focused
 * idle session of the same project. Resolves false when the session could not start.
 */
export async function launchSlash(cwd: string, text: string, opts: { into?: SessionMeta | null; projectId?: string; accountId?: string } = {}): Promise<boolean> {
  const st = useStore.getState();
  if (opts.into) {
    st.setActiveSessionId(opts.into.id);
    st.setMainTab('session');
    return sendPrompt(opts.into.id, text);
  }
  const created = await sessionCreate({
    cwd,
    name: text.split(' ')[0].replace(/^\//, ''),
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
    ...(opts.accountId ? { accountId: opts.accountId } : {}),
  }).catch(() => null);
  if (!created?.ok) {
    showToast(created && !created.ok ? created.error.message : 'Could not start the session.', 'error');
    return false;
  }
  st.setFocusedPane('main');
  st.setActiveSessionId(created.data.id);
  st.setMainTab('session');
  return sendPrompt(created.data.id, text);
}
