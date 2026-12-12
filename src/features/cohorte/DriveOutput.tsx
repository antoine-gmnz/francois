// FRAN-78 (CL-3) — the drive's last lines, readable: one typed row per line
// (header, step, speaker, decision, error, anything else as-is), with a
// Readable | Raw switch remembered app-wide. `compact` is the session panel's
// form (CL-6): the last three readable lines, no switch.
// Figma C1 421:44610 / C2 421:45062, block "Agent output".

import { SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { StateIcon } from '../../ui/StateIcon';
import { clock, RUN_KIND } from './feature-detail';
import { compactLines, parseDriveTail, speakerHue, useTailModeStore, type DriveDecision, type TailMode } from './drive-lines';
import { DRIVE_TAIL_MAX } from './feature-view';
import { stagedLines, stepFigure, type OutputLine } from './stage-lines';
import './cohorte.css';
import './drive-output.css';

const MODES: { mode: TailMode; label: string }[] = [
  { mode: 'readable', label: 'Readable' },
  { mode: 'raw', label: 'Raw' },
];

/** The Readable | Raw switch, for the block header. */
export function TailModeSwitch(): JSX.Element {
  const mode = useTailModeStore((s) => s.mode);
  const setMode = useTailModeStore((s) => s.setMode);
  return (
    <span className="drive-out__modes" role="group" aria-label="Output format">
      {MODES.map((m) => (
        <button key={m.mode} type="button" className={`drive-out__mode${m.mode === mode ? ' drive-out__mode--on' : ''}`} aria-pressed={m.mode === mode} onClick={() => setMode(m.mode)}>
          {m.label}
        </button>
      ))}
    </span>
  );
}

function Decision({ d }: { d: DriveDecision }) {
  return (
    <>
      <span className="drive-out__q">{d.question}</span>
      <span className="drive-out__arrow" aria-hidden>
        →
      </span>
      <strong className="drive-out__a">{d.answer}</strong>
      {d.source && <span className="drive-out__src">{d.source}</span>}
    </>
  );
}

function Row({ line, now }: { line: OutputLine; now: number }): JSX.Element {
  let body: ReactNode;
  switch (line.kind) {
    case 'header':
      body = (
        <>
          <SquareTerminal size={12} aria-hidden className="drive-out__icon" />
          <strong className="drive-out__verb">{line.verb}</strong>
          {line.args && <span className="drive-out__args">{line.args}</span>}
          {line.at && <span className="drive-out__at">{clock(line.at, now)}</span>}
        </>
      );
      break;
    case 'stage':
      body = (
        <>
          <StateIcon kind={RUN_KIND[line.row.state]} size={14} className="drive-out__state" />
          <span className="drive-out__step">{line.row.name}</span>
          {line.row.model !== '—' && <span className="drive-out__src">{line.row.model}</span>}
          {line.row.note && line.row.state !== 'done' && <span className="drive-out__note">{line.row.note}</span>}
          <span className="drive-out__at">{stepFigure(line.row)}</span>
        </>
      );
      break;
    case 'step':
      body = (
        <>
          <span className="drive-out__step">{line.name}</span>
          {line.model && <span className="drive-out__src">{line.model}</span>}
        </>
      );
      break;
    case 'speaker':
      body = (
        <>
          <span className={`drive-out__who drive-out__who--${speakerHue(line.who)}`}>{line.who}</span>
          <span className="drive-out__text">{line.decision ? <Decision d={line.decision} /> : line.text}</span>
        </>
      );
      break;
    case 'decision':
      body = (
        <span className="drive-out__text">
          <Decision d={line} />
        </span>
      );
      break;
    case 'error':
      body = (
        <>
          <span className="drive-out__who">error</span>
          <span className="drive-out__text">{line.text}</span>
        </>
      );
      break;
    case 'plain':
      body = <span className="drive-out__text drive-out__text--plain">{line.text}</span>;
      break;
  }
  return (
    <li className={`drive-out__line drive-out__line--${line.kind}${line.kind === 'stage' ? ` drive-out__line--${line.row.state}` : ''}`} title={line.raw}>
      {body}
    </li>
  );
}

export interface DriveOutputProps {
  tail: readonly string[];
  now: number;
  /** the feature's document: its `stages[]` give the step lines a state and a duration (CL-7) */
  state?: CohorteFeatureState;
  /** the session panel's form: last three readable lines, Readable only */
  compact?: boolean;
}

/** The lines themselves, in the mode the switch is on (always Readable when compact). */
export default function DriveOutput({ tail, now, state, compact = false }: DriveOutputProps): JSX.Element {
  const mode = useTailModeStore((s) => s.mode);
  const last = tail.slice(-DRIVE_TAIL_MAX);
  if (!compact && mode === 'raw') return <pre className="cohorte-tail">{last.join('\n')}</pre>;
  const parsed = parseDriveTail(last);
  const all: OutputLine[] = state ? stagedLines(parsed, state, now) : parsed;
  const lines = compact ? compactLines(all) : all;
  return (
    <ol className={`drive-out${compact ? ' drive-out--compact' : ''}`} aria-label="Drive output">
      {lines.map((l, i) => (
        <Row key={`${i}:${l.raw}`} line={l} now={now} />
      ))}
    </ol>
  );
}
