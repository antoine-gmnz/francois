// cohorte-run — `cohorte run` on the Tickets screen: the Run box of an epic (start it, see each ticket,
// pause / cancel / resume / continue) and the compact line a run that is not done keeps above the list.
// A row opens its ticket's feature: the card that answers a checkpoint lives there, never here.

import { Pause, Play, Square, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CohorteTicketRun } from '../../../contract/cohorte-native-v4';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { SettingsSelect } from '../../ui/Settings';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { openFeature, runBusyTicket, runTicketRun } from './actions';
import { CANCEL_ARM_MS } from './drive-control';
import type { Tone } from './feature-detail';
import { epicStart, PARALLEL_CHOICES, PARALLEL_DEFAULT, RUN_LINE, runActionFor, runButtons, runHeadline, runOfEpic, runRows, runTitle, type RunButton } from './runs';
import './cohorte.css';
import './ticket-run.css';

const ICON: Record<RunButton['id'], typeof Pause> = { pause: Pause, resume: Play, cancel: Square, continue: Play };
const TONE_ICON: Record<Tone, StateKind> = { running: 'running', attention: 'question', success: 'done', danger: 'failed', idle: 'idle' };

/** An epic's Run box: what starting it does while it never ran, else where it stands. */
export function EpicRun({ root, epic }: { root: string; epic: string }): JSX.Element {
  const run = useCohorteStore((s) => runOfEpic(s.roots[root]?.runs ?? [], epic));
  return run ? <RunState root={root} run={run} /> : <RunStart root={root} epic={epic} />;
}

function RunStart({ root, epic }: { root: string; epic: string }): JSX.Element {
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const busy = useCohorteStore((s) => s.busy[draftKey(root, runBusyTicket(epic))] === true);
  const [parallel, setParallel] = useState(PARALLEL_DEFAULT);
  const [error, setError] = useState<string | null>(null);
  const start = epicStart(tickets ?? [], epic);
  return (
    <section className="ticket-run" aria-label="Run">
      <h4 className="ticket-summary__label">Run</h4>
      <p className="ticket-run__line">{RUN_LINE}</p>
      {start.note && <p className="ticket-run__line">{start.note}</p>}
      <div className="ticket-run__actions">
        <label className="ticket-run__parallel">
          At once
          <SettingsSelect value={String(parallel)} disabled={busy} onChange={(e) => setParallel(Number(e.target.value))}>
            {PARALLEL_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </SettingsSelect>
        </label>
        <Button
          size="sm"
          variant="primary"
          busy={busy}
          disabled={busy || !start.can}
          onClick={() => {
            setError(null);
            void runTicketRun(root, epic, { verb: 'run', tickets: [epic], parallel }).then(setError);
          }}
        >
          <Play size={12} aria-hidden /> Run this epic
        </Button>
      </div>
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function RunState({ root, run }: { root: string; run: CohorteTicketRun }): JSX.Element {
  const features = useCohorteStore((s) => s.roots[root]?.features);
  const busy = useCohorteStore((s) => s.busy[draftKey(root, runBusyTicket(run.key))] === true);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!cancelArmed) return;
    const t = setTimeout(() => setCancelArmed(false), CANCEL_ARM_MS);
    return () => clearTimeout(t);
  }, [cancelArmed]);

  const head = runHeadline(run);
  const buttons = runButtons(run, features ?? {}, cancelArmed);
  const click = (b: RunButton) => {
    if (busy) return;
    if (b.id === 'cancel' && !b.armed) {
      setCancelArmed(true);
      return;
    }
    setCancelArmed(false);
    setError(null);
    const action = b.id === 'continue' ? runActionFor(run) : ({ verb: 'run-control', key: run.key, op: b.id } as const);
    void runTicketRun(root, run.key, action as Parameters<typeof runTicketRun>[2]).then(setError);
  };
  return (
    <section className="ticket-run" aria-label={`Run · ${runTitle(run)}`} aria-busy={busy}>
      <h4 className="ticket-summary__label">Run</h4>
      <p className={`ticket-run__head ticket-run__head--${head.tone}`}>
        <StateIcon kind={TONE_ICON[head.tone]} size={14} />
        <span className="ticket-run__label">{head.label}</span>
        <span className="ticket-run__detail">
          {head.detail} · {run.parallel} at once
        </span>
      </p>
      <ol className="ticket-run__rows">
        {runRows(run).map((r) => (
          <li key={r.id}>
            <button type="button" className={`ticket-run__row${r.waits ? ' ticket-run__row--waits' : ''}`} title={r.waits ? 'Open it to answer' : 'Open this ticket'} onClick={() => openFeature(root, r.id)}>
              <StateIcon kind={r.icon} size={12} />
              <span className="ticket-run__text">
                <span className="truncate">{r.title}</span>
                <span className="ticket-run__what truncate">{r.line}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {run.trackerError && (
        <p className="ticket-run__warn">
          <TriangleAlert size={12} aria-hidden /> The team’s tracker was not updated: {run.trackerError}
        </p>
      )}
      {buttons.some((b) => b.id === 'continue') && <p className="ticket-run__line">{RUN_LINE}</p>}
      {buttons.length > 0 && (
        <div className="ticket-run__actions">
          {buttons.map((b) => {
            const Icon = ICON[b.id];
            return (
              <Button key={b.id} size="sm" variant={b.tier} disabled={busy} title={b.hint} onClick={() => click(b)}>
                <Icon size={12} aria-hidden /> {b.label}
              </Button>
            );
          })}
        </div>
      )}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** One line per run that is not done. An epic's opens its summary; a list of tickets unfolds here, having no epic to hold it. */
export function RunLine({ root, run, onEpic }: { root: string; run: CohorteTicketRun; onEpic: (epic: string) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const head = runHeadline(run);
  const epic = run.epic?.id ?? null;
  return (
    <div className="ticket-run-line">
      <button
        type="button"
        className={`ticket-run-line__head ticket-run__head--${head.tone}`}
        aria-expanded={epic ? undefined : open}
        title={epic ? 'Open the epic' : undefined}
        onClick={() => (epic ? onEpic(epic) : setOpen((o) => !o))}
      >
        <StateIcon kind={TONE_ICON[head.tone]} size={14} />
        <span className="ticket-run-line__title truncate">Run · {runTitle(run)}</span>
        <span className="ticket-run__label">{head.label}</span>
        <span className="ticket-run__detail">{head.detail}</span>
      </button>
      {!epic && open && <RunState root={root} run={run} />}
    </div>
  );
}
