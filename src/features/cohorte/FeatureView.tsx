// cohorte-native-v4 FR-34 — one feature's view (main-pane tab `cohorte:<root>/<ticket>`).

import { ArrowLeft, ExternalLink } from 'lucide-react';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { Tag } from '../../ui/Tag';
import { openTickets } from './actions';
import { driveTail, phaseStrip } from './feature-view';
import { isWaitingOnYou } from './linkage';
import { costLabel } from './settings';
import DriveControls from './DriveControls';
import WaitingCard from './WaitingCard';
import './cohorte.css';

export default function FeatureView({ root, ticketId }: { root: string; ticketId: string }): JSX.Element {
  const state = useCohorteStore((s) => s.roots[root]?.features[ticketId]);
  const ticket = useCohorteStore((s) => s.roots[root]?.tickets.find((t) => t.id === ticketId));
  const loaded = useCohorteStore((s) => s.roots[root]?.loaded === true);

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
  const strip = phaseStrip(f.phase);
  const tail = driveTail(state.drive);
  return (
    <div className="cohorte-view">
      <header className="cohorte-view__head">
        {back}
        <h2 className="cohorte-view__title">{f.title}</h2>
        <Tag>{f.ticketId}</Tag>
        <span className="cohorte-view__spacer" />
        <span className="cohorte-view__cost" title="Cost so far">{costLabel(f.costUsd)}</span>
      </header>
      <div className="cohorte-view__body scz">
        <dl className="cohorte-facts">
          {f.branch && (<><dt>Branch</dt><dd><code>{f.branch}</code></dd></>)}
          {f.worktree && (<><dt>Worktree</dt><dd><code>{f.worktree}</code></dd></>)}
          {f.pr && (<><dt>PR</dt><dd><code>{f.pr}</code> <ExternalLink size={11} aria-hidden /></dd></>)}
          {f.rounds > 0 && (<><dt>Rounds</dt><dd>{f.rounds}</dd></>)}
        </dl>
        {f.warning && <p className="cohorte-view__warn">{f.warning}</p>}
        <div className="cohorte-strip" aria-label={`Phase ${f.phase}`}>
          {strip.steps.map((s) => (
            <span key={s.id} className={`cohorte-strip__seg cohorte-strip__seg--${s.state}`} title={s.id} />
          ))}
        </div>
        <ol className="cohorte-stages" aria-label="Stages">
          {strip.steps.map((s) => (
            <li key={s.id} className={`cohorte-stages__item cohorte-stages__item--${s.state}`}>
              <span className="cohorte-stages__dot" aria-hidden />
              {s.id}
            </li>
          ))}
          {strip.terminal && <li className={`cohorte-stages__item cohorte-stages__item--${strip.terminal}`}>{strip.terminal}</li>}
        </ol>
        {(isWaitingOnYou(state.waiting.code) || state.waiting.code === 'elsewhere') && <WaitingCard root={root} state={state} />}
        <DriveControls root={root} state={state} />
        {tail.length > 0 && (
          <section>
            <h3 className="cohorte-view__sub">Drive{state.drive?.running ? ' · running' : ''}</h3>
            <pre className="cohorte-tail">{tail.join('\n')}</pre>
          </section>
        )}
      </div>
    </div>
  );
}
