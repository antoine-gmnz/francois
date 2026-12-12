// The Fleet's timeline (Figma 60c 435:46289, light 435:46549): one row per step in plan order, what
// its session has done since it started, and what the queued ones wait on. fleet-timeline.ts decides
// all of it; this paints it. The axis and its lines are drawn apart from the list of rows, so that
// the list alone can scroll (FV-6).

import type { CSSProperties } from 'react';
import type { SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import { fleetCardDomId, type FleetCard } from '../../lib/fleet-cards';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useStore } from '../../lib/store';
import { StateIcon } from '../../ui/StateIcon';
import { fleetTimeline, timelineTick, type TimelineLink, type TimelineMark, type TimelineRow } from './fleet-timeline';
import { CHIP_WIDTH, linkGutter, linkPath, ROW_HEIGHT, type LinkGutter } from './fleet-timeline-links';
import './fleet-timeline.css';

export interface FleetTimelineProps {
  fleet: FleetState;
  cards: readonly FleetCard[];
  sessions: readonly SessionMeta[];
}

// Places on the axis, the only inline styles here: each is a moment, known at runtime.
const percent = (n: number) => `${n * 100}%`;
const fromLeft = (at: number): CSSProperties => ({ left: percent(at) });
const fromRight = (at: number): CSSProperties => ({ right: percent(1 - at) });
const between = (from: number, to: number): CSSProperties => ({ ...fromRight(to), width: percent(to - from) });

export function FleetTimeline({ fleet, cards, sessions }: FleetTimelineProps): JSX.Element {
  const runningSince = useStore((s) => s.runningSince);
  const waitingSince = useStore((s) => s.waitingSince);
  const tick = timelineTick(cards);
  const now = useElapsedClock(tick !== null, tick ?? undefined);
  const { rows, ticks, now: nowLabel, links, done, next } = fleetTimeline({ fleet, cards, sessions, runningSince, waitingSince, now });
  const gutter = linkGutter(links, rows.some((r) => r.kind === 'queued'));
  const size = {
    '--fleet-tl-row': `${ROW_HEIGHT}px`,
    '--fleet-tl-gutter': `${gutter.width}px`,
    '--fleet-tl-chip': `${CHIP_WIDTH}px`,
    '--fleet-tl-chip-at': `${gutter.chip}px`,
  } as CSSProperties;

  return (
    <section className="fleet-tl" aria-label="Timeline" style={size}>
      <header className="fleet-tl__head">
        <span className="fleet-tl__title">Timeline</span>
        <span className="fleet-tl__done">{done}</span>
        {next && (
          <span className="fleet-tl__next truncate" title={next}>
            {next}
          </span>
        )}
      </header>
      <div className="fleet-tl__chart">
        <div className="fleet-tl__axis" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t.at} className="fleet-tl__tick" style={fromLeft(t.at)}>
              {t.label}
            </span>
          ))}
          {nowLabel && <span className="fleet-tl__tick fleet-tl__tick--now">{nowLabel}</span>}
        </div>
        <div className="fleet-tl__body">
          <div className="fleet-tl__lines" aria-hidden="true">
            {ticks.map((t) => (
              <i key={t.at} className="fleet-tl__line" style={fromLeft(t.at)} />
            ))}
            {nowLabel && <i className="fleet-tl__line fleet-tl__line--now" />}
          </div>
          <div className="fleet-tl__rows">
            <ol className="fleet-tl__list">
              {rows.map((row) => (
                <Row key={row.key} row={row} />
              ))}
            </ol>
            {links.length > 0 && <Links links={links} gutter={gutter} rows={rows.length} />}
          </div>
        </div>
      </div>
    </section>
  );
}

function Row({ row }: { row: TimelineRow }) {
  return (
    <li>
      <button type="button" className={`fleet-tl__row fleet-tl__row--${row.kind}`} aria-label={row.label} title={row.label} onClick={() => showCard(row.key)}>
        <span className="fleet-tl__label">
          <span className="fleet-tl__number">{row.number}</span>
          <StateIcon kind={row.icon} size={13} />
          <span className="fleet-tl__name truncate">{row.name}</span>
        </span>
        <span className="fleet-tl__track">
          {row.bars.map((b) => (
            <i key={b.tone} className={`fleet-tl__bar fleet-tl__bar--${b.tone}`} style={between(b.from, b.to)} />
          ))}
          {row.mark && <Mark mark={row.mark} />}
        </span>
        {row.kind === 'queued' && <span className="fleet-tl__chip">next</span>}
      </button>
    </li>
  );
}

/** Words at a moment of the axis, on the side that has room; at its start, with no line, when undated. */
function Mark({ mark: { at, text } }: { mark: TimelineMark }) {
  if (at === null) return <span className="fleet-tl__mark fleet-tl__mark--undated truncate">{text}</span>;
  const late = at > 0.6;
  return (
    <span className={late ? 'fleet-tl__mark fleet-tl__mark--late truncate' : 'fleet-tl__mark truncate'} style={late ? fromRight(at) : fromLeft(at)}>
      {text}
    </span>
  );
}

/** One path for the links that can still be met, one over it for those that cannot: theirs never blend. */
function Links({ links, gutter, rows }: { links: readonly TimelineLink[]; gutter: LinkGutter; rows: number }) {
  const path = (blocked: boolean) =>
    links
      .filter((l) => l.blocked === blocked)
      .map((l) => linkPath(l, gutter))
      .join('');
  return (
    <svg className="fleet-tl__links" width={gutter.width} height={rows * ROW_HEIGHT} aria-hidden="true">
      <path className="fleet-tl__link" d={path(false)} />
      <path className="fleet-tl__link fleet-tl__link--blocked" d={path(true)} />
    </svg>
  );
}

/** Scrolls to the step's card and lands the keyboard on it, as the Conductor's *needs you* line does. */
function showCard(stepKey: string) {
  const card = document.getElementById(fleetCardDomId(stepKey));
  card?.scrollIntoView({ block: 'nearest' });
  card?.focus({ preventScroll: true });
}
