// FRAN-48 (TC-7) — the vendor a session runs on, as a 12/16/24px mark. Shared by
// the transcript, the roster and the accounts page (Figma "T1 · Provider marks",
// 363:36574 — whose drawings are stand-ins and never ship).
//
// An official brand-kit file (provider-mark.ts `OFFICIAL_MARKS`) is painted as a
// CSS mask in the neutral --text-primary, exactly as provided and never tinted;
// every other provider draws its one-letter monogram on a neutral tile. `live`
// is a separate cyan dot (--state-running: the live thing), so state never
// recolours a vendor's mark. Size and asset URL vary at runtime, hence the two
// inline custom properties (the same trade Icon.tsx makes).
//
// FRAN-49 (TC-8): `live` also brings the mark itself alive — each provider plays
// its own CSS loop (provider-mark.css) — and the live → not-live edge plays one
// 280ms pop while the dot's halo fades. The phase is decided by provider-mark.ts
// (`nextMarkPhase`); the pop is settled on a TIMER, not `animationend`, which
// never fires under `display: none` (a held pane would replay it when shown).

import { useEffect, useState, type CSSProperties } from 'react';
import {
  initialMarkPhase,
  MARK_LAND_MS,
  nextMarkPhase,
  providerMarkAsset,
  providerMarkClassName,
  providerMarkLabel,
  providerMonogram,
  type MarkPhase,
  type ProviderKind,
} from './provider-mark';
import './provider-mark.css';

export type ProviderMarkSize = 12 | 16 | 24;

export interface ProviderMarkProps {
  provider: ProviderKind;
  size?: ProviderMarkSize;
  /** The provider is writing right now: the --state-running dot plus the mark's
   *  own loop. Pass it for ONE mark per active turn — history stays still. */
  live?: boolean;
  className?: string;
  /** Accessible label; defaults to the vendor's name. Pass '' when a visible label sits beside it. */
  title?: string;
}

export function ProviderMark({ provider, size = 16, live = false, className, title }: ProviderMarkProps): JSX.Element {
  const asset = providerMarkAsset(provider);
  const label = title ?? providerMarkLabel(provider);
  const phase = useMarkPhase(live);
  return (
    <span
      className={providerMarkClassName(provider, size, phase, className)}
      style={{ '--provider-mark-size': `${size}px` } as CSSProperties}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      title={label || undefined}
    >
      {asset ? (
        <span
          className="provider-mark__glyph"
          style={{ '--provider-mark-src': `url("${asset}")` } as CSSProperties}
          aria-hidden="true"
        />
      ) : (
        <span className="provider-mark__monogram" aria-hidden="true">
          <span className="provider-mark__letter">{providerMonogram(provider)}</span>
        </span>
      )}
      {/* Kept through the landing so its halo can fade rather than vanish. */}
      {phase !== 'idle' && <span className="provider-mark__live" aria-hidden="true" />}
    </span>
  );
}

/** live / landing / idle for this mount. Derived during render (React's
 *  "adjust state on a prop change" pattern), so the pop starts on the same
 *  commit `live` drops — never one frame late — and a mount never pops. */
function useMarkPhase(live: boolean): MarkPhase {
  const [phase, setPhase] = useState<MarkPhase>(() => initialMarkPhase(live));
  const next = nextMarkPhase(phase, live);
  if (next !== phase) setPhase(next);
  useEffect(() => {
    if (phase !== 'landing') return undefined;
    const t = setTimeout(() => setPhase('idle'), MARK_LAND_MS);
    return () => clearTimeout(t);
  }, [phase]);
  return next;
}
