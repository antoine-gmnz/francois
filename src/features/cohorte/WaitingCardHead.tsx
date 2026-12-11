// FRAN-76 (CL-1) — the top of a waiting card: state glyph · plain-language label · phase,
// the age and the ticket on the right, then the reason as a 16px title and grey context.
// Exported on its own so the compact card (CL-6) can reuse it.

import type { ReactNode } from 'react';
import { StateIcon } from '../../ui/StateIcon';
import { Tag } from '../../ui/Tag';
import { cardHeading, phaseNote, type CardKind } from './waiting-card';
import './cohorte.css';

export interface WaitingCardHeadProps {
  kind: CardKind;
  /** Cohorte's raw phase, shown in grey after the label */
  phase?: string | null;
  /** `waiting 6m`; omitted when the card has no date */
  age?: string | null;
  ticket?: string;
  /** the reason's title (`splitReason`); nothing renders when empty */
  title?: string;
  context?: string | null;
  /** extra content under the context (e.g. who drives the feature) */
  children?: ReactNode;
}

export default function WaitingCardHead({ kind, phase, age, ticket, title, context, children }: WaitingCardHeadProps): JSX.Element {
  const { label, icon } = cardHeading(kind);
  const note = phaseNote(phase);
  return (
    <>
      <header className="cohorte-card__head">
        <StateIcon kind={icon} size={14} />
        <span className="cohorte-card__heading">{label}</span>
        {note && <span className="cohorte-card__phase">· {note}</span>}
        <span className="cohorte-card__head-end">
          {age && <span className="cohorte-card__age">{age}</span>}
          {ticket && <Tag>{ticket}</Tag>}
        </span>
      </header>
      {title && <p className="cohorte-card__title">{title}</p>}
      {context && <p className="cohorte-card__context">{context}</p>}
      {children}
    </>
  );
}
