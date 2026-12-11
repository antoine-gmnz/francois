// FRAN-65 — the bar and its counters under the *Sessions* title (Figma S2 "Fleet pulse" 417:42395).
// All four segments stay mounted: an empty one has no width and is out of the tab order, so a count
// that leaves or comes back grows from nothing instead of popping.

import type { PulseSegment } from './fleet-pulse';
import './fleet-pulse.css';

export function FleetPulse({ segments, onJump }: { segments: readonly PulseSegment[]; onJump: (segment: PulseSegment) => void }): JSX.Element | null {
  if (segments.every((s) => s.count === 0)) return null;
  return (
    <div
      className="fleet-pulse"
      // The roster's own Enter handler listens on window: a focused button must not also open a row.
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.stopPropagation();
      }}
    >
      <div className="fleet-pulse__bar">
        {segments.map((s) => (
          <button
            key={s.key}
            type="button"
            className={`fleet-pulse__segment fleet-pulse__segment--${s.key}${s.count === 0 ? ' fleet-pulse__segment--empty' : ''}`}
            // eslint-disable-next-line no-restricted-syntax -- runtime value: the segment's share of the fleet
            style={{ flexGrow: s.count }}
            disabled={s.count === 0}
            aria-label={`${s.count} ${s.label}`}
            title={`${s.count} ${s.label}`}
            onClick={() => onJump(s)}
          />
        ))}
      </div>
      <div className="fleet-pulse__legend">
        {segments
          .filter((s) => s.key !== 'idle')
          .map((s) => (
            <button
              key={s.key}
              type="button"
              className={`fleet-pulse__count fleet-pulse__count--${s.key}`}
              disabled={s.count === 0}
              title={`${s.count} ${s.label}`}
              aria-label={`${s.count} ${s.label}`}
              onClick={() => onJump(s)}
            >
              <span className="fleet-pulse__dot" />
              <span className="fleet-pulse__figure">{s.count}</span>
              <span className="fleet-pulse__word">{s.label}</span>
            </button>
          ))}
      </div>
    </div>
  );
}
