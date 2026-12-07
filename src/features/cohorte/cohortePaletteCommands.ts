// cohorte-native-v4 FR-37/FR-33/FR-38 — the ⌘K commands. Each is enabled only
// where it applies: the project ones need a detected Cohorte root for the
// active project/session.

import { useCohorteStore } from '../../lib/cohorteStore';
import { registerPaletteCommand } from '../palette/palette';
import { openTickets } from './actions';
import { refreshCohorte } from './cohorteFeed';
import { menuContext } from './menu-run';
import { requestCohorteSettings } from './settings-request';

function detectedRoot(): string | null {
  return menuContext()?.root ?? null;
}

let registered = false;

/** Idempotent — call once at app bootstrap, after the built-ins so these list last. */
export function registerCohortePaletteCommands(): void {
  if (registered) return;
  registered = true;

  registerPaletteCommand({
    id: 'cohorte-actions',
    glyph: '◈',
    name: 'Cohorte: Actions…',
    hint: () => 'Ctrl/Cmd+Shift+C',
    enabled: () => menuContext() !== null,
    run: () => {
      const ctx = menuContext();
      if (ctx) useCohorteStore.getState().openMenu(ctx);
    },
  });

  registerPaletteCommand({
    id: 'cohorte-tickets',
    glyph: '≡',
    name: 'Cohorte: Tickets',
    enabled: () => detectedRoot() !== null,
    run: () => {
      const root = detectedRoot();
      if (root) openTickets(root);
    },
  });

  registerPaletteCommand({
    id: 'cohorte-refresh',
    glyph: '↻',
    name: 'Cohorte: Refresh',
    run: () => {
      void refreshCohorte();
    },
  });

  registerPaletteCommand({
    id: 'cohorte-settings',
    glyph: '⚙',
    name: 'Cohorte: Settings',
    run: () => requestCohorteSettings(),
  });
}
