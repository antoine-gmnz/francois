// cohorte-native-v4 FR-31 (agent output) — the questions an agent asked, with
// their options. Picking an option only writes `Header: label` into the reply
// box: nothing is sent until the person presses the card's own button.

import type { CohorteQuestion } from '../../../contract/cohorte-native-v4';
import { isPicked, withPick } from './agent-output';
import './cohorte.css';
import './feature-view.css';

export interface RunQuestionsProps {
  questions: CohorteQuestion[];
  /** the reply box's text; omitted = read-only (an answered question in the log) */
  draft?: string;
  onDraft?: (next: string) => void;
  disabled?: boolean;
}

export default function RunQuestions({ questions, draft, onDraft, disabled = false }: RunQuestionsProps): JSX.Element {
  const interactive = draft !== undefined && onDraft !== undefined;
  return (
    <ol className="cohorte-questions">
      {questions.map((q, qi) => (
        <li key={qi} className="cohorte-questions__item">
          <p className="cohorte-questions__q">
            {q.header && <span className="cohorte-questions__header">{q.header}</span>}
            {q.question}
            {q.multiSelect && <span className="cohorte-questions__multi"> · pick any</span>}
          </p>
          {q.options.length > 0 && (
            <div className="cohorte-questions__options" role={interactive ? 'group' : undefined} aria-label={q.header ?? q.question}>
              {q.options.map((o) => {
                const picked = interactive && isPicked(draft, q, o.label);
                return interactive ? (
                  <button
                    key={o.label}
                    type="button"
                    className={`cohorte-option${picked ? ' cohorte-option--picked' : ''}`}
                    aria-pressed={picked}
                    disabled={disabled}
                    onClick={() => onDraft(withPick(draft, q, o.label))}
                  >
                    <span className="cohorte-option__label">{o.label}</span>
                    {o.description && <span className="cohorte-option__desc">{o.description}</span>}
                  </button>
                ) : (
                  <span key={o.label} className="cohorte-option cohorte-option--static">
                    <span className="cohorte-option__label">{o.label}</span>
                    {o.description && <span className="cohorte-option__desc">{o.description}</span>}
                  </span>
                );
              })}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
