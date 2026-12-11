// FRAN-77 (CL-2) — a CP2 question as choices: the header as a tag, the question as the
// card's title, one row per option (a radio, or a box when several may be picked). A pick
// is held by the card and leads the note Continue sends (`composeNote`); nothing is sent here.
// Exported on its own so the compact card (CL-6) can reuse it.

import type { CohorteQuestion } from '../../../contract/cohorte-native-v4';
import { Radio } from '../../ui/Radio';
import { Tag } from '../../ui/Tag';
import { isChosen, type Picks } from './question-choices';
import './cohorte.css';

export interface QuestionChoicesProps {
  questions: readonly CohorteQuestion[];
  picks: Picks;
  onPick?: (question: number, label: string, multi: boolean) => void;
  disabled?: boolean;
  /** shown but not pickable (a terminal-only question: no Continue to carry the pick) */
  readOnly?: boolean;
}

export default function QuestionChoices({ questions, picks, onPick, disabled = false, readOnly = false }: QuestionChoicesProps): JSX.Element {
  return (
    <div className="cohorte-choices">
      {questions.map((q, qi) => (
        <div key={qi} className="cohorte-choices__question">
          <p className="cohorte-card__title cohorte-choices__title">
            {q.header && <Tag className="cohorte-choices__tag">{q.header}</Tag>}
            <span>{q.question}</span>
          </p>
          <div className="cohorte-choices__options" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
            {q.options.map((o) => {
              const on = isChosen(picks, qi, o.label);
              return (
                <button
                  key={o.label}
                  type="button"
                  role={q.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  className={`cohorte-choice${on ? ' cohorte-choice--on' : ''}`}
                  disabled={disabled || readOnly || !onPick}
                  onClick={() => onPick?.(qi, o.label, q.multiSelect)}
                >
                  {q.multiSelect ? (
                    <span className="cohorte-choice__box" aria-hidden>
                      {on ? '☑' : '☐'}
                    </span>
                  ) : (
                    <Radio on={on} className="cohorte-choice__radio" />
                  )}
                  <span className="cohorte-choice__text">
                    <span className="cohorte-choice__label">{o.label}</span>
                    {o.description && <span className="cohorte-choice__desc">{o.description}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
