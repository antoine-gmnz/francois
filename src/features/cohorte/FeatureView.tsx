// cohorte-native-v4 FR-34 — one feature's view (main-pane tab `cohorte:<root>/<ticket>`).
// FRAN-79 (CL-4, Figma C1 421:44610): the phase bar with one line under it, then
// two columns — the waiting card and the agent output on the left (the plan,
// runs, decisions and run transcript follow), the ticket card and the Run box
// on a 300px right column that drops under the left one below 1080px.

import { ArrowLeft, GitBranch } from 'lucide-react';
import { useState } from 'react';
import type { CohorteDecision, CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { Tag } from '../../ui/Tag';
import { openTickets } from './actions';
import { clock, decisionRows, headline, LEAD_PHASES, RUN_KIND, stageRows, type RunState, type Tone } from './feature-detail';
import { phaseLine, phaseTone } from './feature-layout';
import { DRIVE_TAIL_MAX, driveTail } from './feature-view';
import { leadDecisions } from './lead-decisions';
import { isWaitingOnYou } from './linkage';
import { liveRunOf, runTitle } from './runs';
import { parseDriveTail, useTailModeStore } from './drive-lines';
import { drawsStage, stagedLines } from './stage-lines';
import { cardKind } from './waiting-card';
import { costLabel } from './settings';
import AbandonControl from './AbandonControl';
import DriveControls from './DriveControls';
import DriveOutput, { TailModeSwitch } from './DriveOutput';
import AgentOutput from './AgentOutput';
import { RunBox, TicketCard } from './FeatureAside';
import PhaseSegments from './PhaseSegments';
import { useOpenFile } from './useOpenFile';
import WaitingCard from './WaitingCard';
import './cohorte.css';
import './feature-view.css';
import './feature-compartments.css';

const TONE_KIND: Record<Tone, StateKind> = { running: 'running', attention: 'question', success: 'done', danger: 'failed', idle: 'idle' };
const RUN_LABEL: Record<RunState, string> = { done: 'Done', live: 'Running', failed: 'Failed', stopped: 'Stopped' };

export default function FeatureView({ root, ticketId }: { root: string; ticketId: string }): JSX.Element {
  const state = useCohorteStore((s) => s.roots[root]?.features[ticketId]);
  const ticket = useCohorteStore((s) => s.roots[root]?.tickets.find((t) => t.id === ticketId));
  const run = useCohorteStore((s) => liveRunOf(s.roots[root]?.runs ?? [], ticketId));
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);
  const now = useElapsedClock(state != null, state?.drive?.running ? 1000 : 30_000);
  const readable = useTailModeStore((s) => s.mode === 'readable');

  const back = (
    <Button size="sm" variant="ghost" onClick={() => openTickets(root)}>
      <ArrowLeft size={12} aria-hidden /> Tickets
    </Button>
  );
  if (!state) {
    // A ticket nobody has taken yet opens on its card rather than on an empty pane.
    if (ticket) {
      return (
        <div className="cohorte-view">
          <header className="cohorte-view__head">
            {back}
            <h2 className="cohorte-view__title">{ticket.title}</h2>
            <Tag>{ticket.id}</Tag>
          </header>
          <div className="cohorte-view__body scz">
            <div className="cohorte-cols">
              <div className="cohorte-cols__main">
                <p className="cohorte-block__empty">
                  {run ? `Part of the run ${runTitle(run)}: Cohorte starts it when its turn comes.` : 'No feature has started for this ticket yet.'}
                </p>
              </div>
              <aside className="cohorte-cols__aside">
                <TicketCard key={ticket.id} ticket={ticket} now={now} />
              </aside>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="cohorte-view">
        <header className="cohorte-view__head">{back}</header>
        <EmptyPane>{loaded ? 'Ticket no longer exists.' : 'No feature has started for this ticket yet.'}</EmptyPane>
      </div>
    );
  }

  const f = state.feature;
  const head = headline(state, now);
  const cardShown = isWaitingOnYou(state.waiting.code) || state.waiting.code === 'elsewhere';
  // each thing once (FR-15): the CP1 card lists the lead's decisions, the output its stages
  const onCard = cardShown && cardKind(state) === 'cp1' ? leadDecisions(f) : [];
  const stagesDrawn = readable && drawsStage(stagedLines(parseDriveTail(driveTail(state.drive)), state, now));
  return (
    <div className="cohorte-view">
      <header className="cohorte-view__head">
        {back}
        <h2 className="cohorte-view__title">{f.title}</h2>
        <Tag>{f.ticketId}</Tag>
        <span className={`cohorte-pill cohorte-pill--${head.tone}`}>
          {head.tone === 'attention' ? <span className="cohorte-pill__dot" aria-hidden /> : <StateIcon kind={TONE_KIND[head.tone]} size={12} />}
          {head.label}
          {head.since && <span className="cohorte-pill__since">· {head.since}</span>}
        </span>
        <span className="cohorte-view__spacer" />
        <span className="cohorte-view__cost" title="Cost so far">
          {costLabel(f.costUsd)}
        </span>
      </header>
      <div className="cohorte-view__body scz">
        <PhaseBar state={state} tone={head.tone} now={now} />
        {f.warning && <p className="cohorte-view__warn">{f.warning}</p>}
        <div className="cohorte-cols">
          <div className="cohorte-cols__main">
            {cardShown ? (
              <WaitingCard root={root} state={state} />
            ) : (
              <section className={`cohorte-now cohorte-now--${head.tone}`} aria-label="Now">
                <h3 className="cohorte-view__sub">Now</h3>
                <p className="cohorte-now__text">{head.detail}</p>
              </section>
            )}
            <DriveBlock key={f.ticketId} root={root} state={state} now={now} />
            <AgentOutput root={root} state={state} now={now} />
            <PlanSection state={state} />
            <RunsSection key={ticketId} state={state} now={now} folds={stagesDrawn} />
            <DecisionsSection state={state} now={now} shown={onCard} />
          </div>
          <aside className="cohorte-cols__aside">
            {ticket && <TicketCard key={ticket.id} ticket={ticket} now={now} />}
            <RunBox root={root} feature={f} />
            <DriveControls root={root} state={state} />
            <AbandonControl root={root} state={state} cardShown={cardShown} ownsStrip={!cardShown} />
          </aside>
        </div>
      </div>
    </div>
  );
}

/** Ten segments, one per Cohorte phase (named on hover), and one line saying where it stands. */
function PhaseBar({ state, tone, now }: { state: CohorteFeatureState; tone: Tone; now: number }) {
  const f = state.feature;
  const line = phaseLine(state, now);
  return (
    <div className={phaseTone(f, tone)}>
      <PhaseSegments feature={f} />
      <p className="cohorte-phases__line">
        <span className="cohorte-phases__phase">{line.phase}</span>
        <span className="cohorte-phases__what">
          {line.step != null && ` · step ${line.step} of ${line.total}`} · {line.doing}
        </span>
        <span className="cohorte-view__spacer" />
        {f.branch && (
          <span className="cohorte-phases__branch" title={f.branch}>
            <GitBranch size={12} aria-hidden />
            {f.branch}
          </span>
        )}
        {f.rounds > 0 && <span className="cohorte-phases__round">· round {f.rounds}</span>}
      </p>
    </div>
  );
}

/** The drive's last lines (CL-3), with the Readable | Raw switch in the block's header. */
function DriveBlock({ root, state, now }: { root: string; state: CohorteFeatureState; now: number }) {
  const log = useOpenFile(root, state.feature.ticketId, 'log');
  const drive = state.drive;
  const tail = driveTail(drive);
  const started = drive?.startedAt ? clock(drive.startedAt, now) : '';
  return (
    <section className="cohorte-block" aria-label="Agent output">
      <h3 className="cohorte-block__title cohorte-block__title--drive">
        Agent output
        <span className="cohorte-block__meta">{tail.length > 0 ? `last ${DRIVE_TAIL_MAX} lines` : ''}</span>
        <span className="cohorte-view__spacer" />
        <span className={`cohorte-side__state${drive?.running ? ' cohorte-side__state--live' : ''}`}>{drive ? (drive.running ? 'running' : 'stopped') : 'none'}</span>
        {tail.length > 0 && <TailModeSwitch />}
        {drive?.log && (
          <Button size="sm" variant="ghost" title={drive.log} onClick={log.open}>
            Open log
          </Button>
        )}
      </h3>
      {log.error && (
        <p className="cohorte-card__error" role="alert">
          {log.error}
        </p>
      )}
      {drive ? (
        <>
          {tail.length > 0 ? <DriveOutput tail={tail} now={now} state={state} /> : <p className="cohorte-block__empty">No output yet.</p>}
          <p className="cohorte-side__foot" title={drive.log}>
            {[drive.pid > 0 && `pid ${drive.pid}`, started && `started ${started}`].filter(Boolean).join(' · ')}
          </p>
        </>
      ) : (
        <p className="cohorte-block__empty">No background drive has run for this feature.</p>
      )}
    </section>
  );
}

function PlanSection({ state }: { state: CohorteFeatureState }) {
  const plan = state.feature.plan;
  if (!plan) {
    if (!LEAD_PHASES.has(state.feature.phase)) return null;
    return (
      <section className="cohorte-block">
        <h3 className="cohorte-block__title">Plan</h3>
        <p className="cohorte-block__empty">The lead has not written a plan yet.</p>
      </section>
    );
  }
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <div className="cohorte-plan__group">
        <h4 className="cohorte-plan__label">{title}</h4>
        <ul className="cohorte-list">
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <section className="cohorte-block">
      <h3 className="cohorte-block__title">
        Plan {plan.size && <span className="cohorte-block__meta">size {plan.size}</span>}
      </h3>
      {plan.summary && <p className="cohorte-block__text">{plan.summary}</p>}
      {list('Open questions', plan.questions)}
      {plan.criteria.length > 0 && (
        <div className="cohorte-plan__group">
          <h4 className="cohorte-plan__label">Acceptance criteria</h4>
          <ul className="cohorte-criteria">
            {plan.criteria.map((c) => (
              <li key={c.id}>
                <span className="cohorte-criteria__id">{c.id}</span>
                {c.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.surfaces.map((s) => (
        <div key={s.key}>{list(`Tasks · ${s.key}`, s.tasks)}</div>
      ))}
      {list('Assumptions', plan.assumptions)}
      {list('Risks', plan.risks)}
    </section>
  );
}

/** `folds`: the output above already draws the stages — the table (costs, older runs) waits behind its heading. */
function RunsSection({ state, now, folds }: { state: CohorteFeatureState; now: number; folds: boolean }) {
  const [unfolded, setUnfolded] = useState(false);
  const rows = stageRows(state.feature, now);
  if (rows.length === 0) return null;
  if (folds && !unfolded) {
    return (
      <section className="cohorte-block">
        <button type="button" className="cohorte-block__title cohorte-block__fold" aria-expanded={false} onClick={() => setUnfolded(true)}>
          <span aria-hidden>▸</span> Runs · {rows.length}
        </button>
      </section>
    );
  }
  return (
    <section className="cohorte-block">
      <h3 className="cohorte-block__title">
        {folds ? (
          <button type="button" className="cohorte-block__title cohorte-block__fold" aria-expanded onClick={() => setUnfolded(false)}>
            <span aria-hidden>▾</span> Runs
          </button>
        ) : (
          'Runs'
        )}{' '}
        <span className="cohorte-block__meta">{state.feature.rounds > 0 ? `${state.feature.rounds} review round${state.feature.rounds === 1 ? '' : 's'}` : ''}</span>
      </h3>
      <table className="cohorte-runs">
        <thead>
          <tr>
            <th>Step</th>
            <th>Model</th>
            <th>Duration</th>
            <th>Cost</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="cohorte-runs__name">{r.name}</td>
              <td className="cohorte-runs__mono">{r.model}</td>
              <td className="cohorte-runs__mono">{r.duration}</td>
              <td className="cohorte-runs__mono">{r.cost}</td>
              <td>
                <span className={`cohorte-runs__state cohorte-runs__state--${r.state}`} title={r.note || undefined}>
                  <StateIcon kind={RUN_KIND[r.state]} size={12} />
                  {RUN_LABEL[r.state]}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function DecisionsSection({ state, now, shown }: { state: CohorteFeatureState; now: number; shown: readonly CohorteDecision[] }) {
  const rows = decisionRows(state.feature, shown);
  if (rows.length === 0) return null;
  return (
    <section className="cohorte-block">
      <h3 className="cohorte-block__title">Decisions</h3>
      <ul className="cohorte-decisions">
        {rows.map((d) => (
          <li key={d.key} className="cohorte-decisions__item">
            <span className="cohorte-decisions__stage">{d.stage}</span>
            <span className="cohorte-decisions__body">
              <span className="cohorte-decisions__q">
                {d.question} → <strong>{d.chosen}</strong>
              </span>
              <span className="cohorte-decisions__by">
                by {d.by}
                {d.rationale && ` — ${d.rationale}`}
              </span>
            </span>
            <span className="cohorte-decisions__at">{clock(d.at, now)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
