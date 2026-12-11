// cohorte-native-v4 FR-34 — one feature's view (main-pane tab `cohorte:<root>/<ticket>`).
// Layout adapted from Figma "26 · Cohorte / Run view" (156:15293): a status pill
// in the header, a five-step track with each label under its own segment, then
// the main column (what happens now, the ticket, the plan, the runs, the
// decisions) beside an aside (the drive's log, the facts).

import { ArrowLeft } from 'lucide-react';
import type { CohorteFeatureState, CohorteTicket } from '../../../contract/cohorte-native-v4';
import { githubOpenUrl } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { StateIcon } from '../../ui/StateIcon';
import type { StateKind } from '../../ui/state-kind';
import { Tag } from '../../ui/Tag';
import { openTickets } from './actions';
import { clock, decisionRows, headline, stageRows, track, type RunState, type Tone, type TrackState } from './feature-detail';
import { driveTail } from './feature-view';
import { isWaitingOnYou } from './linkage';
import { costLabel } from './settings';
import AbandonControl from './AbandonControl';
import DriveControls from './DriveControls';
import AgentOutput from './AgentOutput';
import { useHeldCp4 } from './useHeldCp4';
import WaitingCard from './WaitingCard';
import './cohorte.css';
import './feature-view.css';

const TONE_KIND: Record<Tone, StateKind> = { running: 'running', attention: 'question', success: 'done', danger: 'failed', idle: 'idle' };
const TRACK_KIND: Record<TrackState, StateKind> = { done: 'done', live: 'running', todo: 'pending', failed: 'failed', abandoned: 'idle' };
const RUN_KIND: Record<RunState, StateKind> = { done: 'done', live: 'running', failed: 'failed', stopped: 'idle' };
const RUN_LABEL: Record<RunState, string> = { done: 'Done', live: 'Running', failed: 'Failed', stopped: 'Stopped' };

export default function FeatureView({ root, ticketId }: { root: string; ticketId: string }): JSX.Element {
  const state = useCohorteStore((s) => s.roots[root]?.features[ticketId]);
  const ticket = useCohorteStore((s) => s.roots[root]?.tickets.find((t) => t.id === ticketId));
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);
  const now = useElapsedClock(state != null, state?.drive?.running ? 1000 : 30_000);
  // jira-cohorte-bridge FR-20c: a CP4 proposal held from Jira shows its card.
  const held = useHeldCp4(root, ticketId);

  const back = (
    <Button size="sm" variant="ghost" onClick={() => openTickets(root)}>
      <ArrowLeft size={12} aria-hidden /> Tickets
    </Button>
  );
  if (!state) {
    return (
      <div className="cohorte-view">
        <header className="cohorte-view__head">{back}</header>
        <EmptyPane>{loaded && !ticket ? 'Ticket no longer exists.' : 'No feature has started for this ticket yet.'}</EmptyPane>
      </div>
    );
  }

  const f = state.feature;
  const head = headline(state, now);
  const cardShown = isWaitingOnYou(state.waiting.code) || state.waiting.code === 'elsewhere' || held != null;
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
        <Track state={state} tone={head.tone} />
        {f.warning && <p className="cohorte-view__warn">{f.warning}</p>}
        <div className="cohorte-detail">
          <div className="cohorte-detail__main">
            {cardShown ? (
              <WaitingCard root={root} state={state} />
            ) : (
              <section className={`cohorte-now cohorte-now--${head.tone}`} aria-label="Now">
                <h3 className="cohorte-view__sub">Now</h3>
                <p className="cohorte-now__text">{head.detail}</p>
                {state.drive?.running && state.drive.tail.length > 0 && <p className="cohorte-now__last">{state.drive.tail[state.drive.tail.length - 1]}</p>}
              </section>
            )}
            <AgentOutput root={root} state={state} now={now} />
            <TicketSection ticket={ticket} />
            <PlanSection state={state} />
            <RunsSection state={state} now={now} />
            <DecisionsSection state={state} now={now} />
          </div>
          <aside className="cohorte-detail__aside">
            <DriveSection state={state} now={now} />
            <DriveControls root={root} state={state} />
            <AbandonControl root={root} state={state} cardShown={cardShown} ownsStrip={!cardShown} />
            <FactsSection root={root} state={state} now={now} />
          </aside>
        </div>
      </div>
    </div>
  );
}

/** The current step wears the headline's tone: violet when it waits on you, cyan only while something runs. */
function Track({ state, tone }: { state: CohorteFeatureState; tone: Tone }) {
  const steps = track(state.feature);
  const liveKind: StateKind = tone === 'running' ? 'running' : tone === 'attention' ? 'question' : 'pending';
  return (
    <ol className={`cohorte-track cohorte-track--${tone}`} aria-label={`Phase ${state.feature.phase}`}>
      {steps.map((s) => (
        <li key={s.id} className={`cohorte-track__step cohorte-track__step--${s.state}`} aria-current={s.state === 'live' ? 'step' : undefined}>
          <span className="cohorte-track__bar" aria-hidden />
          <span className="cohorte-track__row">
            <StateIcon kind={s.state === 'live' ? liveKind : TRACK_KIND[s.state]} size={12} />
            <span className="cohorte-track__label">{s.label}</span>
            <span className="cohorte-track__detail">{s.state === 'live' ? (tone === 'attention' ? 'waiting' : s.detail) : s.state === 'todo' ? '' : s.state}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function TicketSection({ ticket }: { ticket: CohorteTicket | undefined }) {
  if (!ticket || (!ticket.need && ticket.criteria.length === 0)) return null;
  return (
    <section className="cohorte-block">
      <h3 className="cohorte-block__title">
        Ticket <span className="cohorte-block__meta">{[ticket.type, ticket.priority, ticket.size !== '?' ? ticket.size : null].filter(Boolean).join(' · ')}</span>
      </h3>
      {ticket.need && <p className="cohorte-block__text">{ticket.need}</p>}
      {ticket.criteria.length > 0 && (
        <ul className="cohorte-list">
          {ticket.criteria.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PlanSection({ state }: { state: CohorteFeatureState }) {
  const plan = state.feature.plan;
  if (!plan) {
    if (!['provisioning', 'framing', 'freezing'].includes(state.feature.phase)) return null;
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

function RunsSection({ state, now }: { state: CohorteFeatureState; now: number }) {
  const rows = stageRows(state.feature, now);
  if (rows.length === 0) return null;
  return (
    <section className="cohorte-block">
      <h3 className="cohorte-block__title">
        Runs <span className="cohorte-block__meta">{state.feature.rounds > 0 ? `${state.feature.rounds} review round${state.feature.rounds === 1 ? '' : 's'}` : ''}</span>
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

function DecisionsSection({ state, now }: { state: CohorteFeatureState; now: number }) {
  const rows = decisionRows(state.feature);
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

function DriveSection({ state, now }: { state: CohorteFeatureState; now: number }) {
  const drive = state.drive;
  const tail = driveTail(drive);
  const started = drive?.startedAt ? clock(drive.startedAt, now) : '';
  return (
    <section className="cohorte-side">
      <h3 className="cohorte-side__title">
        Drive
        <span className={`cohorte-side__state${drive?.running ? ' cohorte-side__state--live' : ''}`}>{drive ? (drive.running ? 'running' : 'stopped') : 'none'}</span>
      </h3>
      {drive ? (
        <>
          {tail.length > 0 ? <pre className="cohorte-tail">{tail.join('\n')}</pre> : <p className="cohorte-block__empty">No output yet.</p>}
          <p className="cohorte-side__foot" title={drive.log}>
            pid {drive.pid}
            {started && ` · started ${started}`}
          </p>
        </>
      ) : (
        <p className="cohorte-block__empty">Nothing has driven this feature from Francois.</p>
      )}
    </section>
  );
}

function FactsSection({ root, state, now }: { root: string; state: CohorteFeatureState; now: number }) {
  const f = state.feature;
  return (
    <section className="cohorte-side">
      <h3 className="cohorte-side__title">Details</h3>
      <dl className="cohorte-facts">
        <dt>Phase</dt>
        <dd>
          <code>{f.phase}</code>
        </dd>
        {f.branch && (
          <>
            <dt>Branch</dt>
            <dd>
              <code>{f.branch}</code>
            </dd>
          </>
        )}
        {f.worktree && (
          <>
            <dt>Worktree</dt>
            <dd>
              <code>{f.worktree}</code>
            </dd>
          </>
        )}
        {f.pr && (
          <>
            <dt>PR</dt>
            <dd>
              <button type="button" className="cohorte-facts__link" onClick={() => void githubOpenUrl({ cwd: root, url: f.pr as string })}>
                {f.pr}
              </button>
            </dd>
          </>
        )}
        <dt>Cost</dt>
        <dd>{costLabel(f.costUsd)}</dd>
        {f.createdAt && (
          <>
            <dt>Started</dt>
            <dd>{clock(f.createdAt, now)}</dd>
          </>
        )}
        {f.updatedAt && (
          <>
            <dt>Updated</dt>
            <dd>{clock(f.updatedAt, now)}</dd>
          </>
        )}
      </dl>
    </section>
  );
}
