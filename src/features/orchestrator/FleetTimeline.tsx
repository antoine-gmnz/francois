// The Fleet's timeline (Figma 60c 435:46289, light 435:46549): one row per step in plan order, what
// its session has done since it started, and what the queued ones wait on. fleet-timeline.ts decides
// all of it; this paints it. The axis and its lines are drawn apart from the rows, which alone scroll
// past 8 steps (60d 439:46659): the links are in there with them, so each stays on its rows.

import { useState, type CSSProperties } from 'react';
import type { SessionMeta } from '../../../contract/common';
import type { FleetState } from '../../../contract/orchestrator';
import type { FleetCard } from '../../lib/fleet-cards';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useStore } from '../../lib/store';
import { StateIcon } from '../../ui/StateIcon';
import { isLargeFleet, liveWindowStart, TIMELINE_ROWS } from './fleet-large';
import { fleetTimeline, timelineTick, type TimelineLink, type TimelineMark, type TimelineRow } from './fleet-timeline';
import { CHIP_WIDTH, linkGutter, linkPath, ROW_HEIGHT, type LinkGutter } from './fleet-timeline-links';
import type { FleetMotion } from './fleet-motion';
import { useTimelineScroll } from './useTimelineScroll';
import './fleet-timeline.css';

export interface FleetTimelineProps {
  fleet: FleetState;
  cards: readonly FleetCard[];
  sessions: readonly SessionMeta[];
  /** A click on a step's row. */
  onPick: (stepKey: string) => void;
  /** What a step just did, while its animation plays. */
  motionOf?: (stepKey: string) => FleetMotion | null;
}

// Places on the axis, the only inline styles here: each is a moment, known at runtime.
const percent = (n: number) => `${n * 100}%`;
const fromLeft = (at: number): CSSProperties => ({ left: percent(at) });
const fromRight = (at: number): CSSProperties => ({ right: percent(1 - at) });
const between = (from: number, to: number): CSSProperties => ({ ...fromRight(to), width: percent(to - from) });

export function FleetTimeline({ fleet, cards, sessions, onPick, motionOf }: FleetTimelineProps): JSX.Element {
  const runningSince = useStore((s) => s.runningSince);
  const waitingSince = useStore((s) => s.waitingSince);
  const tick = timelineTick(cards);
  const now = useElapsedClock(tick !== null, tick ?? undefined);
  const { rows, ticks, now: nowLabel, links, done, next } = fleetTimeline({ fleet, cards, sessions, runningSince, waitingSince, now });
  const gutter = linkGutter(links, rows.some((r) => r.kind === 'queued'));
  const large = isLargeFleet(cards);
  // One stop for Tab, the arrows do the rest: the last row they were on, else the first live one.
  const [visited, setVisited] = useState<string | null>(null);
  const stop = rows.find((r) => r.key === visited) ?? rows[liveWindowStart(cards) ?? 0];
  const scroll = useTimelineScroll(fleet.orchestratorId, large ? liveWindowStart(cards) : 0);
  const size = {
    '--fleet-tl-row': `${ROW_HEIGHT}px`,
    '--fleet-tl-rows': TIMELINE_ROWS,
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
              {t.label && <span>{t.label}</span>}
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
          <div {...scroll} className={large ? 'fleet-tl__rows fleet-tl__rows--scroll scz' : 'fleet-tl__rows'}>
            <div className="fleet-tl__sheet">
              <ol className="fleet-tl__list">
                {rows.map((row) => (
                  <Row key={row.key} row={row} landed={motionOf?.(row.key) === 'done'} tabStop={row === stop} onPick={onPick} onVisit={setVisited} />
                ))}
              </ol>
              {links.length > 0 && <Links links={links} gutter={gutter} rows={rows.length} />}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

interface RowProps {
  row: TimelineRow;
  /** It has just finished: its bar settles from solid green. */
  landed: boolean;
  tabStop: boolean;
  onPick: (stepKey: string) => void;
  onVisit: (stepKey: string) => void;
}

function Row({ row, landed, tabStop, onPick, onVisit }: RowProps) {
  const name = `fleet-tl__row fleet-tl__row--${row.kind}`;
  return (
    <li>
      <button
        type="button"
        data-step={row.key}
        className={landed ? `${name} fleet-tl__row--landed` : name}
        tabIndex={tabStop ? 0 : -1}
        aria-label={row.label}
        title={row.label}
        onClick={() => onPick(row.key)}
        onFocus={() => onVisit(row.key)}
      >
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
