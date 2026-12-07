// cohorte-native-v4 FR-37 — the composer's entry to the Cohorte actions menu.
// Rendered only for a session inside a detected Cohorte project.

import { Icon } from '../../ui/Icon';
import type { SessionMeta } from '../../../contract/common';
import { useCohorteStore } from '../../lib/cohorteStore';
import { menuContext } from './menu-run';
import './cohorte.css';

export default function CohorteComposerControl({ session }: { session: SessionMeta }): JSX.Element | null {
  const detected = useCohorteStore((s) => s.detections[session.cwd]?.state === 'detected');
  if (!detected) return null;
  return (
    <button
      type="button"
      className="cohorte-composer"
      title="Cohorte actions · Ctrl/Cmd+Shift+C"
      onClick={() => {
        const ctx = menuContext();
        if (ctx) useCohorteStore.getState().openMenu(ctx);
      }}
    >
      <Icon name="cohorte" size={12} /> Cohorte
    </button>
  );
}
