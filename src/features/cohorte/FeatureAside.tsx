// FRAN-79 (CL-4) — the feature view's right column: the ticket card (need +
// acceptance criteria) and the Run box (branch, worktree, PR, rounds, cost).
// Figma C1 421:44610. The ticket card also stands alone for a ticket nobody
// has taken yet.

import { useState } from 'react';
import type { CohorteFeature, CohorteTicket } from '../../../contract/cohorte-native-v4';
import { githubOpenUrl } from '../../lib/api';
import { Tag } from '../../ui/Tag';
import { runFacts, ticketCard } from './feature-layout';
import './feature-compartments.css';

export function TicketCard({ ticket, now }: { ticket: CohorteTicket; now: number }): JSX.Element {
  const [whole, setWhole] = useState(false);
  const c = ticketCard(ticket, now);
  const criteria = whole ? c.criteria : c.shown;
  return (
    <section className="cohorte-box" aria-label="Ticket">
      <h3 className="cohorte-box__title">
        Ticket
        <span className="cohorte-box__tags">
          {c.tags.map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
        </span>
      </h3>
      {c.need && (
        <div className="cohorte-box__group">
          <h4 className="cohorte-box__label">Need</h4>
          <p className={`cohorte-box__need${whole ? '' : ' cohorte-box__need--clamped'}`}>{c.need}</p>
        </div>
      )}
      {c.criteria.length > 0 && (
        <div className="cohorte-box__group">
          <h4 className="cohorte-box__label">Acceptance criteria · {c.criteria.length}</h4>
          <ol className="cohorte-box__criteria">
            {criteria.map((x, i) => (
              <li key={i}>
                <span className="cohorte-box__num">{i + 1}</span>
                {x}
              </li>
            ))}
          </ol>
        </div>
      )}
      {c.more > 0 && !whole && (
        <button type="button" className="cohorte-box__more" onClick={() => setWhole(true)}>
          Show the whole ticket · {c.more} more
        </button>
      )}
      <dl className="cohorte-box__facts cohorte-box__facts--foot">
        {c.requester && (
          <div className="cohorte-box__fact">
            <dt>Requester</dt>
            <dd>{c.requester}</dd>
          </div>
        )}
        {(
          [
            ['Key', c.key],
            ['Epic', c.epic],
            ['Depends on', c.dependsOn],
          ] as const
        ).map(
          ([label, value]) =>
            value && (
              <div key={label} className="cohorte-box__fact">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
        {c.updated && (
          <div className="cohorte-box__fact">
            <dt>Updated</dt>
            <dd>{c.updated}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

export function RunBox({ root, feature }: { root: string; feature: CohorteFeature }): JSX.Element {
  return (
    <section className="cohorte-box" aria-label="Run">
      <h3 className="cohorte-box__title">Run</h3>
      <dl className="cohorte-box__facts cohorte-box__facts--mono">
        {runFacts(feature).map((f) => (
          <div key={f.label} className="cohorte-box__fact">
            <dt>{f.label}</dt>
            <dd title={f.value}>
              {f.url ? (
                <button type="button" className="cohorte-box__link" onClick={() => void githubOpenUrl({ cwd: root, url: f.url as string })}>
                  {f.value}
                </button>
              ) : (
                f.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
