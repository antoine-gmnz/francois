// Figma 67 · Pick up — through cohorte (`346:33878`, light L67 `349:35243`) — jira-cohorte-bridge
// FR-7/FR-8. Inside the New task detail pane, under the ticket: **HOW TO WORK IT** (two radio
// cards, *A session* | *Through cohorte*) and, for Through cohorte, **BECOMES A COHORTE TICKET**
// (the expected id right, mono; `cohorte field ← Jira source` rows). A ticket cohorte already has
// shows its cohorte line and **Open in the cohorte view** instead — it cannot be filed twice.
// The confirmation strip itself is rendered by TicketTaskBody above the footer.

import type { JiraTicketDetail } from '../../../contract/jira-tickets';
import { Button } from '../../ui/Button';
import { Radio } from '../../ui/Radio';
import { openFeature } from '../cohorte/actions';
import { cohorteLine, previewRows } from './through-cohorte';
import type { ThroughCohorte as State } from './useThroughCohorte';
import './through-cohorte.css';

export function ThroughCohorte({ tc, ticket, projectName, onOpen }: { tc: State; ticket: JiraTicketDetail; projectName: string; onOpen: () => void }): JSX.Element | null {
  const { offer, linked } = tc;
  if (!offer) return null;

  if (linked) {
    const line = cohorteLine(linked.ticket, linked.state);
    return (
      <div className="through-cohorte">
        <span className="ticket-task__eyebrow">How to work it</span>
        <div className="through-cohorte__linked">
          <div className="through-cohorte__linked-text">
            <span className="through-cohorte__id">{linked.ticket.id}</span>
            <span className={`through-cohorte__line through-cohorte__line--${line.tone}`}>{line.text}</span>
            {linked.others.length > 0 && <span className="ticket-task__hint">also filed as {linked.others.join(', ')}</span>}
          </div>
          <Button
            size="sm"
            onClick={() => {
              onOpen();
              openFeature(offer.root, linked.ticket.id);
            }}
          >
            Open in the cohorte view
          </Button>
        </div>
        {linked.active && <p className="ticket-task__hint">cohorte drives {ticket.key}: Francois's own Start and Hand back writes are off for it.</p>}
      </div>
    );
  }

  if (tc.pull) {
    return (
      <div className="through-cohorte">
        <span className="ticket-task__eyebrow">Through cohorte</span>
        <p className="ticket-task__hint">{tc.pull}</p>
      </div>
    );
  }

  const version = offer.version ? `cohorte ${offer.version}` : 'cohorte';
  const busy = tc.step !== null;
  const card = (mode: 'session' | 'cohorte', title: string, body: string) => (
    <div
      role="radio"
      aria-checked={tc.mode === mode}
      tabIndex={0}
      className={tc.mode === mode ? 'through-cohorte__card through-cohorte__card--on' : 'through-cohorte__card'}
      onClick={() => !busy && tc.setMode(mode)}
      onKeyDown={(e) => {
        if (busy || (e.key !== ' ' && e.key !== 'Enter')) return;
        e.preventDefault();
        e.stopPropagation();
        tc.setMode(mode);
      }}
    >
      <span className="through-cohorte__card-head">
        <Radio on={tc.mode === mode} />
        {mode === 'cohorte' && <span className="through-cohorte__glyph" aria-hidden>⟨</span>}
        {title}
      </span>
      <span className="through-cohorte__card-body">{body}</span>
    </div>
  );

  return (
    <div className="through-cohorte">
      <span className="ticket-task__eyebrow">How to work it</span>
      <div className="through-cohorte__cards" role="radiogroup" aria-label="How to work it">
        {card('session', 'A session', 'You drive it. Francois moves the ticket to In Progress now and hands it back at the end.')}
        {card(
          'cohorte',
          'Through cohorte',
          `The lead frames it with you (CP1), the autopilot builds and reviews, you ship (CP3) and merge. ${version} · ${projectName}.`,
        )}
      </div>

      {tc.mode === 'cohorte' && (
        <div className="through-cohorte__preview">
          <div className="through-cohorte__preview-head">
            <span className="ticket-task__eyebrow">Becomes a cohorte ticket</span>
            <span className="through-cohorte__id" title="The id cohorte will give it (a -2 is added if it is taken)">
              {tc.expectedId}
            </span>
          </div>
          {tc.draft.phase === 'loading' && <p className="ticket-task__hint">Reading the ticket…</p>}
          {tc.draft.phase === 'error' && <p className="ticket-task__error">{tc.draft.error.message}</p>}
          {tc.draft.phase === 'ok' && (
            <table className="through-cohorte__table">
              <tbody>
                {previewRows(tc.draft.data, ticket, tc.todoCountsAsValidated).map((r) => (
                  <tr key={r.field} className={r.muted ? 'through-cohorte__row through-cohorte__row--muted' : 'through-cohorte__row'}>
                    <td className="through-cohorte__field">{r.field}</td>
                    <td className="through-cohorte__value">{r.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
