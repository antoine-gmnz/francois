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

import type { CSSProperties } from 'react';
import { providerMarkAsset, providerMarkLabel, providerMonogram, type ProviderKind } from './provider-mark';
import './provider-mark.css';

export type ProviderMarkSize = 12 | 16 | 24;

export interface ProviderMarkProps {
  provider: ProviderKind;
  size?: ProviderMarkSize;
  /** The session is running right now: adds the --state-running dot. */
  live?: boolean;
  className?: string;
  /** Accessible label; defaults to the vendor's name. Pass '' when a visible label sits beside it. */
  title?: string;
}

export function ProviderMark({ provider, size = 16, live = false, className, title }: ProviderMarkProps): JSX.Element {
  const asset = providerMarkAsset(provider);
  const label = title ?? providerMarkLabel(provider);
  const classes = ['provider-mark', `provider-mark--${size}`, live ? 'provider-mark--live' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <span
      className={classes}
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
          {providerMonogram(provider)}
        </span>
      )}
      {live && <span className="provider-mark__live" aria-hidden="true" />}
    </span>
  );
}
