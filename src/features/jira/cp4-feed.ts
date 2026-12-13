// jira-cohorte-bridge FR-20b (JI-11) — the CP4 notice's wiring, mirroring cohorteFeed's
// `raiseNotice` (cohorte-native-v4 FR-36): the attention cue, then the desktop notice behind the
// attention toggle, opened on the ticket's host session. Fed by the ONE `francois://jira/event`
// subscription (`initJiraFeed(consumeJiraEvent)` in App) — this module opens no listener.

import type { JiraEvent } from '../../../contract/jira-tickets';
import type { JiraStoreState } from '../../lib/jiraStore';
import { useNotificationsStore } from '../../lib/notificationsStore';
import { useStore } from '../../lib/store';
import { identityUid, refUid } from '../../lib/ticket-uid';
import { notifyDesktop } from '../notifications/notifications';
import { playAttentionCue } from '../notifications/sound';
import { cp4NoticeFor } from './cp4';

const seen = new Set<string>();

export function consumeJiraEvent(e: JiraEvent, before: JiraStoreState): void {
  if (e.type !== 'cp4.proposal') return;
  const notice = cp4NoticeFor(e, before.cp4[identityUid(e)], seen);
  if (!notice) return;
  // audio-cues: the cue answers to the master sound setting alone (gated inside playAttentionCue).
  playAttentionCue();
  if (!useNotificationsStore.getState().enabled.attention) return;
  const host = useStore
    .getState()
    .sessions.filter((s) => s.ticket && refUid(s.ticket) === notice.uid)
    .sort((a, b) => a.startedAt - b.startedAt)[0];
  void notifyDesktop(notice.body, host?.id);
}
