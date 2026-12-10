// Opening a fleet child from the orchestrator's own pane (Fleet card *Open* / *Review*, the
// Conductor's *needs you · Open*). The same routing the roster's row pick uses: a pick lands in
// the FOCUSED pane (split-by-4 FR-19), then that pane's tab is set — after the select, because
// selecting resets it.
//
// The routing waits for the click to finish dispatching: a split pane takes focus from a
// BUBBLING onClick on its root (SplitPane.tsx), which runs after the card's own handler — so
// routing synchronously would land the child in the pane that was focused BEFORE the click.

import type { SessionId } from '../../../contract/common';
import { useStore } from '../../lib/store';

export function openChild(id: SessionId, tab: 'session' | 'diff' = 'session'): void {
  queueMicrotask(() => {
    const s = useStore.getState();
    if (s.focusedPaneIndex > 0) s.assignToFocusedPane(id);
    else s.setActiveSessionId(id);
    const after = useStore.getState();
    after.setPaneTab(after.focusedPaneIndex, tab);
    after.setFocusedPane('main');
  });
}
