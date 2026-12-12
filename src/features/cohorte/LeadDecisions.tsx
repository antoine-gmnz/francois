// cohorte-lisible-front FR-13/FR-14 (FRAN-82, CL-7) — "What the lead decided · N" on the CP1
// card (Figma C4 427:45526). In the session panel, one line and a way to read them.

import type { CohorteDecision } from '../../../contract/cohorte-native-v4';
import { Tag } from '../../ui/Tag';
import { sourceTag, sourceTitle } from './lead-decisions';
import './lead-decisions.css';

export interface LeadDecisionsProps {
  decisions: readonly CohorteDecision[];
  now: number;
  /** the session panel: the count, and this to read them */
  onRead?: () => void;
}

export default function LeadDecisions({ decisions, now, onRead }: LeadDecisionsProps): JSX.Element | null {
  const n = decisions.length;
  if (n === 0) return null;
  if (onRead) {
    return (
      <p className="lead-decisions__count">
        {n} decision{n === 1 ? '' : 's'} taken by the lead
        <button type="button" className="lead-decisions__read" onClick={onRead}>
          Read {n === 1 ? 'it' : 'them'}
        </button>
      </p>
    );
  }
  return (
    <section className="lead-decisions" aria-label="What the lead decided">
      <h4 className="lead-decisions__title">What the lead decided · {n}</h4>
      <ul className="lead-decisions__list">
        {decisions.map((d, i) => (
          <li key={`${i}:${d.at}`} className="lead-decisions__row" title={sourceTitle(d)}>
            <span className="lead-decisions__text">
              <span className="lead-decisions__q">{d.question}</span>
              <span className="lead-decisions__arrow" aria-label="answer">
                →
              </span>
              <strong className="lead-decisions__a">{d.chosen}</strong>
            </span>
            <Tag>{sourceTag(d, now)}</Tag>
          </li>
        ))}
      </ul>
    </section>
  );
}
