// cohorte-native-v4 FR-8/FR-20/FR-22/FR-36 — the app-wide feed. ONE subscription
// to francois://cohorte/event feeds the store; detection runs for every open
// project root and session cwd; a feature that newly blocks on the user raises a
// desktop notice (and the attention cue). The frontend never polls the CLI.

import { cohorteDetect, cohorteRefresh, cohorteTickets, onCohorteEvent } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { isWindowFocused, notifyDesktop } from '../notifications/notifications';
import { playAttentionCue } from '../notifications/sound';
import { useNotificationsStore } from '../../lib/notificationsStore';
import { linkedFeature, sessionRoot } from './linkage';
import { noticeFor } from './notify';

let started = false;

function raiseNotice(e: Parameters<typeof noticeFor>[0]): void {
  const notice = noticeFor(e);
  if (!notice) return;
  // audio-cues: the cue answers to the master sound setting alone (gated inside
  // playAttentionCue) — never to the desktop-notification toggles, never to focus.
  if (notice.cue) playAttentionCue();
  const enabled = useNotificationsStore.getState().enabled;
  // Attention is unconditional beyond its toggle (notifications FR-7); a failure follows the settled-turn rule.
  if (notice.class === 'attention' ? !enabled.attention : !enabled.turnDone || isWindowFocused()) return;
  const st = useStore.getState();
  const cs = useCohorteStore.getState();
  const js = useJiraStore.getState();
  const ticketLink = (js.settings?.enabled ?? false) && (js.cohorte?.enabled ?? false);
  const linked = st.sessions.find((s) => sessionRoot(s, cs.detections) === e.root && linkedFeature(s, cs.roots[e.root], ticketLink)?.feature.id === e.state.feature.id);
  void notifyDesktop(notice.body, linked?.id);
}

/** Idempotent — called once from App's mount effect. */
export function initCohorteFeed(): void {
  if (started) return;
  started = true;
  void onCohorteEvent((e) => {
    useCohorteStore.getState().applyEvent(e);
    if (e.type === 'feature.changed') raiseNotice(e);
  }).catch(() => {});
}

// ---------- detection (FR-22) ----------

const asked = new Set<string>();
const hydrated = new Set<string>();

async function hydrateRoot(root: string): Promise<void> {
  if (hydrated.has(root)) return;
  hydrated.add(root);
  const res = await cohorteTickets({ root }).catch(() => null);
  if (res?.ok) useCohorteStore.getState().hydrate(root, res.data);
  else hydrated.delete(root);
}

/** Detect once per start directory; `force` re-asks (palette "Cohorte: Refresh"). */
export async function detectDir(startDir: string, force = false): Promise<void> {
  if (!startDir || (asked.has(startDir) && !force)) return;
  asked.add(startDir);
  const res = await cohorteDetect({ startDir }).catch(() => null);
  if (!res?.ok) {
    asked.delete(startDir);
    return;
  }
  const store = useCohorteStore.getState();
  store.setDetection(startDir, res.data);
  if (res.data.state === 'detected' && res.data.root) {
    if (!store.roots[res.data.root]) store.applyEvent({ type: 'detection', startDir, detection: res.data });
    void hydrateRoot(res.data.root);
  }
}

/** Drop directories no longer open, so one that is re-added later is detected again. */
export function forgetClosedDirs(open: readonly string[]): void {
  const keep = new Set(open);
  for (const d of [...asked]) if (!keep.has(d)) asked.delete(d);
}

/** FR-22: re-probe the CLI, re-detect every known directory, immediate poll. */
export async function refreshCohorte(): Promise<void> {
  hydrated.clear();
  await cohorteRefresh({}).catch(() => null);
  await Promise.all([...asked].map((d) => detectDir(d, true)));
}
