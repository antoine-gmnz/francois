// cohorte-native-v4 FR-31/FR-32 — one card per feature that waits on the user.
// Relay buttons run exactly one `cohorte_act`; "…" buttons open the in-card
// confirmation strip where the user types Cohorte's `yes` themselves.

import { ShieldCheck } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionId } from '../../../contract/common';
import { githubOpenUrl } from '../../lib/api';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { Tag } from '../../ui/Tag';
import { runRelay, startConfirm } from './actions';
import ConfirmStrip from './ConfirmStrip';
import Cp4FromJira from './Cp4FromJira';
import { jiraCp4Takes } from './cp4-jira-card';
import { useHeldCp4 } from './useHeldCp4';
import { pendingQuestions } from './agent-output';
import { cardKey } from './feature-view';
import RunQuestions from './RunQuestions';
import { useCohorteRun } from './useCohorteRun';
import TerminalAnswer from './TerminalAnswer';
import { actErrorMessage, answeredAtTerminal, canRun, cardActions, cardBody, cardKind, cardLabel, decisionFor, drivenByLine, takesNote, type CardAction } from './waiting-card';
import './cohorte.css';
import './feature-view.css';

const GENERIC_WAIT = /^the (lead|agent) waits for your (reply|answer)\.?$/i;

export interface WaitingCardProps {
  root: string;
  state: CohorteFeatureState;
  /** the session the action comes from (its account's CLAUDE_CONFIG_DIR is used) */
  sessionId?: SessionId;
  /** the session panel's narrower layout */
  compact?: boolean;
}

export default function WaitingCard({ root, state, sessionId, compact = false }: WaitingCardProps): JSX.Element {
  const kind = cardKind(state);
  const ticket = state.feature.ticketId;
  const atTerminal = answeredAtTerminal(state);
  const actions = cardActions(kind, ticket, { answeredAtTerminal: atTerminal });
  const key = draftKey(root, ticket);
  const note = useCohorteStore((s) => s.drafts[key] ?? '');
  const busy = useCohorteStore((s) => s.busy[key] === true);
  const stripOpen = useCohorteStore((s) => s.confirms[root]?.ticket === ticket);
  const [error, setError] = useState<string | null>(null);
  const hasConfirm = actions.some((a) => a.run.mode === 'confirm');
  // The agent's own questions live only in its run record (AskUserQuestion): read it
  // for the kinds that answer in words, so the reply box never comes without the ask.
  const asksInWords = kind === 'lead' || kind === 'cp1' || kind === 'cp2';
  const f = state.feature;
  const agentRun = useCohorteRun({
    root,
    projectId: asksInWords ? f.projectId : null,
    runId: kind === 'lead' || kind === 'cp1' ? (f.leadRunId ?? f.currentRunId) : (f.currentRunId ?? f.leadRunId),
    sessionId,
    stamp: f.updatedAt,
    live: false,
  });
  const asked = asksInWords ? pendingQuestions(agentRun) : null;
  const setNote = (v: string) => useCohorteStore.getState().setDraft(key, v);
  // jira-cohorte-bridge FR-20c: the requester answered in Jira — the CP4 card proposes her answer.
  const held = useHeldCp4(root, ticket);
  const fromJira = jiraCp4Takes(kind, held) ? held : null;

  const run = (a: CardAction) => {
    if (busy || !canRun(a, note)) return;
    setError(null);
    if (a.run.mode === 'relay') {
      void runRelay(root, ticket, a.run.build(note), sessionId).then(setError);
    } else {
      void startConfirm(root, decisionFor(a.run, note), sessionId).then((err) => setError(err ? actErrorMessage(err) : null));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const what = cardKey(e.key, { targetIsCard: e.target === e.currentTarget, repeat: e.repeat });
    if (what === 'blur') (e.currentTarget as HTMLElement).blur();
    else if (what === 'primary') {
      const primary = actions.find((a) => a.tier === 'primary');
      if (primary) {
        e.preventDefault();
        run(primary);
      }
    }
  };

  if (fromJira) return <Cp4FromJira root={root} ticket={ticket} proposal={fromJira} sessionId={sessionId} compact={compact} />;

  // Cohorte's generic "waits for your reply" says nothing once the agent's own questions show.
  const body = cardBody(state).filter((line) => !(asked && GENERIC_WAIT.test(line)));
  const cls = `cohorte-card cohorte-card--${kind}${compact ? ' cohorte-card--compact' : ''}`;
  return (
    <section className={cls} tabIndex={0} aria-label={`Cohorte · ${ticket}`} aria-busy={busy} onKeyDown={onKeyDown}>
      <header className="cohorte-card__head">
        <span className="cohorte-card__label">{cardLabel(kind)}</span>
        <Tag>{ticket}</Tag>
      </header>
      {kind === 'elsewhere' && <p className="cohorte-card__driven">{drivenByLine(state.waiting)}</p>}
      {body.map((line, i) => (
        <p key={i} className="cohorte-card__text">
          {line}
        </p>
      ))}
      {asked && (
        <div className="cohorte-card__asked">
          <p className="cohorte-card__asked-label">{kind === 'lead' ? 'The lead asks' : 'The agent asks'}</p>
          <RunQuestions questions={asked} draft={note} onDraft={setNote} disabled={busy} />
          {takesNote(actions) && <p className="cohorte-card__hint">Pick an option to fill the reply, edit it if you want, then send.</p>}
        </div>
      )}
      {atTerminal && <TerminalAnswer root={root} ticket={ticket} />}
      {kind === 'cp3' && state.feature.pr && (
        <button type="button" className="cohorte-card__pr" title="Open the pull request" onClick={() => void githubOpenUrl({ cwd: root, url: state.feature.pr as string })}>
          {state.feature.pr}
        </button>
      )}
      {takesNote(actions) && (
        <textarea
          className="cohorte-card__reply"
          aria-label={`Reply on ${ticket}`}
          placeholder={kind === 'lead' ? 'Reply to the lead' : 'Your answer or note'}
          rows={compact ? 2 : 3}
          value={note}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
      {actions.length > 0 && (
        <div className="cohorte-card__actions">
          {actions.map((a) => (
            <Button
              key={a.id}
              size="sm"
              variant={a.tier}
              busy={busy && a.run.mode === 'relay' && a.tier === 'primary'}
              disabled={busy || stripOpen || !canRun(a, note)}
              onClick={() => run(a)}
            >
              {a.run.mode === 'confirm' && <ShieldCheck size={12} aria-hidden />}
              {a.label}
            </Button>
          ))}
        </div>
      )}
      {hasConfirm && !stripOpen && <p className="cohorte-card__hint">“…” actions: you confirm by typing yes.</p>}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {stripOpen && <ConfirmStrip root={root} />}
    </section>
  );
}
