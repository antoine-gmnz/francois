// jira-cohorte-bridge FR-20c (JI-11) — Figma 69 `349:34836` (light L69 `349:35624`): the CP4
// waiting card when the requester answered in Jira. Every word is decided in cp4-jira-card.ts.
//
// Nothing runs when this renders: a verdict button opens the confirmation strip (`cohorte accept
// <t> <verdict> [--note]`), and only the user's typed `yes` records CP4. The note starts empty;
// **Quote** puts the requester's comment in, attributed, and the user edits it as they like.

import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { Cp4Proposal } from '../../../contract/jira-cohorte-bridge';
import type { SessionId } from '../../../contract/common';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { StateIcon } from '../../ui/StateIcon';
import { TicketKey } from '../jira/TicketKey';
import { startConfirm } from './actions';
import ConfirmStrip from './ConfirmStrip';
import { acceptDecision, CP4_NOTE_START, cp4JiraCard, quoteComment, recordPrompt, withQuote, type Cp4Verdict } from './cp4-jira-card';
import { actErrorMessage } from './waiting-card';
import './cohorte.css';

export interface Cp4FromJiraProps {
  root: string;
  /** the cohorte ticket id (the feature's) */
  ticket: string;
  proposal: Cp4Proposal;
  sessionId?: SessionId;
  compact?: boolean;
}

export default function Cp4FromJira({ root, ticket, proposal, sessionId, compact = false }: Cp4FromJiraProps): JSX.Element {
  const card = cp4JiraCard(proposal);
  // Its own field, never the shared reply draft: a leftover note from another card must not
  // arrive here pre-filled (§10.3).
  const [note, setNote] = useState(CP4_NOTE_START);
  const [error, setError] = useState<string | null>(null);
  const confirm = useCohorteStore((s) => s.confirms[root]);
  const stripOpen = confirm?.ticket === ticket;
  const busy = useCohorteStore((s) => s.busy[draftKey(root, ticket)] === true);
  const quote = quoteComment(proposal);

  const record = (verdict: Cp4Verdict) => {
    setError(null);
    void startConfirm(root, acceptDecision(ticket, verdict, note), sessionId).then((err) => setError(err ? actErrorMessage(err) : null));
  };

  return (
    <section className={`cohorte-card cohorte-card--cp4 cohorte-card--jira${compact ? ' cohorte-card--compact' : ''}`} aria-label={`CP4 · ${proposal.key}`}>
      <header className="cohorte-card__head">
        <StateIcon kind="approval" size={16} />
        <span className="cohorte-card__label cohorte-card__label--jira">{card.label}</span>
        <TicketKey value={proposal.key} />
      </header>
      <p className="cohorte-card__moved">{card.moved}</p>
      {card.comment && (
        <blockquote className="cohorte-card__quote">
          <span className="cohorte-card__quote-head">
            {card.comment.head} · {formatRelativeTime(card.comment.at, Date.now())}
          </span>
          <p className="cohorte-card__quote-body">{card.comment.body}</p>
        </blockquote>
      )}
      <p className="cohorte-card__why">{card.explanation}</p>
      <div className="cohorte-card__actions">
        {card.actions.map((a) => (
          <Button key={a.verdict} size="sm" variant={a.tier} disabled={busy || stripOpen} onClick={() => record(a.verdict)}>
            <ShieldCheck size={12} aria-hidden />
            {a.label}
          </Button>
        ))}
      </div>
      <textarea
        className="cohorte-card__reply"
        aria-label={`CP4 note on ${proposal.key}`}
        placeholder="Your note — optional, recorded with CP4"
        rows={compact ? 2 : 3}
        value={note}
        disabled={stripOpen}
        onChange={(e) => setNote(e.target.value)}
      />
      {card.quoteLabel && quote && (
        <div className="cohorte-card__note-row">
          <Button size="sm" variant="ghost" disabled={stripOpen} onClick={() => setNote((n) => withQuote(n, quote))}>
            {card.quoteLabel}
          </Button>
        </div>
      )}
      {!stripOpen && <p className="cohorte-card__hint">Nothing is recorded until you type yes.</p>}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {stripOpen && <ConfirmStrip root={root} prompt={recordPrompt(confirm.decision)} />}
    </section>
  );
}
