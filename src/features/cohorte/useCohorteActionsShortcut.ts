// cohorte-native-v4 FR-37 — Ctrl/Cmd+Shift+C opens the actions menu. A
// document-level listener that stays out of terminals, text fields (other than a
// composer textarea) and open dialogs, like the other global chords.

import { useEffect } from 'react';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { isActionsCombo, NO_PROJECT_FOR_ACTIONS } from './actions-menu';
import { menuContext } from './menu-run';

export function useCohorteActionsShortcut(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isActionsCombo(e)) return;
      const st = useStore.getState();
      const el = document.activeElement as HTMLElement | null;
      const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT');
      if (
        st.newSessionOpen ||
        st.permissionsOpen ||
        st.projectsOpen ||
        st.accountsOpen ||
        st.sessionSettingsId !== null ||
        st.updateModalOpen ||
        st.mainTab === 'shell' ||
        inField ||
        el?.closest?.('.xterm')
      )
        return;
      const ctx = menuContext();
      e.preventDefault();
      // Silence read as a dead shortcut: say what it needs instead.
      if (!ctx) return showToast(NO_PROJECT_FOR_ACTIONS, 'info');
      useCohorteStore.getState().openMenu(ctx);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
