// cohorte-native-v4 FR-31/FR-32 — one card per feature that waits on the user.
// Relay buttons run exactly one `cohorte_act`; "…" buttons open the in-card
// confirmation strip where the user types Cohorte's `yes` themselves.
// FRAN-76 (CL-1): a plain heading, the reason as title + context, and an answer zone
// that owns its buttons. FRAN-77 (CL-2): a CP2 question's options as choices.

import { ShieldCheck } from 'lucide-react';
import { Fragment, useState, type KeyboardEvent } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import type { SessionId } from '../../../contract/common';
import { githubOpenUrl } from '../../lib/api';
import { draftKey, useCohorteStore } from '../../lib/cohorteStore';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { Button } from '../../ui/Button';
import { focusStrip, openFeature, runRelay, startConfirm } from './actions';
import { confirmLock, confirmLockLine } from '../../lib/confirm-lock';
import ClampedText from './ClampedText';
import ConfirmStrip from './ConfirmStrip';
import Cp4FromJira from './Cp4FromJira';
import { jiraCp4Takes } from './cp4-jira-card';
import { useHeldCp4 } from './useHeldCp4';
import { pendingApproval, pendingQuestions } from './agent-output';
import { cardKey } from './feature-view';
import LeadDecisions from './LeadDecisions';
import { leadDecisions } from './lead-decisions';
import QuestionChoices from './QuestionChoices';
import { askedBesideChoices, choicesOf, choicesSignature, noteFor, pickOption, picksFor, readQuestions, type Picks } from './question-choices';
import PermissionAsk from './PermissionAsk';
import RunQuestions from './RunQuestions';
import { useCohorteRun } from './useCohorteRun';
import { useOpenFile } from './useOpenFile';
import TerminalAnswer from './TerminalAnswer';
import WaitingCardHead from './WaitingCardHead';
import {
  actErrorMessage,
  answeredAtTerminal,
  buttonKind,
  canRun,
  cardActions,
  cardKind,
  cardReason,
  confirmHintBefore,
  decisionFor,
  drivenByLine,
  noteRule,
  orderActions,
  permissionCommand,
  splitReason,
  takesNote,
  waitedFor,
  waitingAge,
  type CardAction,
  type CardKind,
} from './waiting-card';
import './cohorte.css';
import './feature-view.css';

const GENERIC_WAIT = /^(the (lead|agent) waits for your (reply|answer)|The lead stopped before it finished\..*)\.?$/i;
const AGE_TICK_MS = 30_000;

const placeholderFor = (kind: CardKind): string =>
  kind === 'lead' ? 'Reply to the lead…' : kind === 'cp1' ? 'Your words — required for Approve and for Correct' : kind === 'cp2' ? 'Your note — required' : 'Your answer or note';

export interface WaitingCardProps {
  root: string;
  state: CohorteFeatureState;
  /** the session the action comes from (its account's CLAUDE_CONFIG_DIR is used) */
  sessionId?: SessionId;
  /** the session panel's narrower layout */
  compact?: boolean;
  /** jira-epic-cohorte brief 74a: the fleet leaves these action ids out (they stay behind Open). */
  omitActions?: readonly string[];
  /**
   * jira-epic-cohorte FR-40 (brief 74c): name another ticket's open confirmation on this root by
   * its Jira key. Given, a button that asks for a `yes` is disabled while one is open, and the card
   * says whose it is; the buttons that need no terminal stay available.
   */
  lockName?: (cohorteId: string) => string;
}

export default function WaitingCard({ root, state, sessionId, compact = false, omitActions, lockName }: WaitingCardProps): JSX.Element {
  const kind = cardKind(state);
  const ticket = state.feature.ticketId;
  const atTerminal = answeredAtTerminal(state);
  const actions = cardActions(kind, ticket, { answeredAtTerminal: atTerminal }).filter((a) => !omitActions?.includes(a.id));
  const key = draftKey(root, ticket);
  const note = useCohorteStore((s) => s.drafts[key] ?? '');
  const busy = useCohorteStore((s) => s.busy[key] === true);
  const stripOpen = useCohorteStore((s) => s.confirms[root]?.ticket === ticket);
  const lock = useCohorteStore((s) => (lockName ? confirmLock(s.confirms[root], ticket) : null));
  const [error, setError] = useState<string | null>(null);
  const ordered = orderActions(actions);
  // CL-2: the options a CP2 question carries; any other shape stays a text line.
  const items = readQuestions(state.waiting.questions);
  const choices = choicesOf(items);
  const texts = items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));
  // picks belong to one question set: a new question never inherits the last one's pick
  const sig = choicesSignature(choices);
  const [heldPicks, setHeldPicks] = useState<{ sig: string; picks: Picks }>({ sig, picks: {} });
  const picks = picksFor(heldPicks, sig);
  const pick = (q: number, label: string, multi: boolean) => setHeldPicks((h) => ({ sig, picks: pickOption(picksFor(h, sig), q, label, multi) }));
  const hasDate = Boolean(state.feature.checkpoint?.openedAt);
  const now = useElapsedClock(hasDate, AGE_TICK_MS);
  const age = compact ? waitedFor(state.feature.checkpoint?.openedAt, now) : waitingAge(state, now);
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
  // one picker per question: the run's copy of a question already shown as choices goes
  const asked = asksInWords ? askedBesideChoices(pendingQuestions(agentRun), choices) : null;
  const permission = kind === 'lead' || kind === 'cp1' ? pendingApproval(agentRun) : null;
  const spec = useOpenFile(root, ticket, 'spec');
  const setNote = (v: string) => useCohorteStore.getState().setDraft(key, v);
  // jira-cohorte-bridge FR-20c: the requester answered in Jira — the CP4 card proposes her answer.
  const held = useHeldCp4(root, ticket);
  const fromJira = jiraCp4Takes(kind, held) ? held : null;

  const run = (a: CardAction) => {
    if (busy || !canRun(a, note) || (lock && a.run.mode === 'confirm')) return;
    setError(null);
    if (a.run.mode === 'relay') {
      void runRelay(root, ticket, a.run.build(noteFor(a, picks, choices, note)), sessionId).then(setError);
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
  const reason = cardReason(state);
  const shownReason = (asked || permission) && reason && GENERIC_WAIT.test(reason) ? null : reason;
  // a failure is not an ask: its message stays plain text rather than a title
  const { title: reasonTitle, context } = kind === 'failed' ? { title: '', context: shownReason } : splitReason(shownReason);
  // CL-2: a choice repeats the reason's question as its own title — say it once.
  const title = choices.some((q) => q.question.trim() === reasonTitle) ? '' : reasonTitle;
  const failure = kind === 'failed' && f.error && f.error !== reason ? f.error : null;
  const rule = noteRule(kind, { choices: choices.length > 0 && !atTerminal, permission: permission !== null });
  const hintBefore = confirmHintBefore(ordered);
  // CL-6: in the panel the context is three lines, and the header or the row already names the ticket
  const clampMore = compact ? (kind === 'lead' || kind === 'cp2' ? 'Show the whole question' : 'Show the whole message') : undefined;
  const cls = `cohorte-card cohorte-card--${kind}${compact ? ' cohorte-card--compact' : ''}`;
  const buttons = ordered.map((a) => (
    <Fragment key={a.id}>
      {a.id === hintBefore && !stripOpen && <span className="cohorte-card__yes-hint">confirm by typing yes</span>}
      <Button
        size="sm"
        variant={buttonKind(kind, a)}
        busy={busy && a.run.mode === 'relay' && a.tier === 'primary'}
        disabled={busy || stripOpen || !canRun(a, note) || (lock !== null && a.run.mode === 'confirm')}
        onClick={() => run(a)}
      >
        {a.run.mode === 'confirm' && <ShieldCheck size={12} aria-hidden />}
        {a.label}
      </Button>
    </Fragment>
  ));
  return (
    <section className={cls} tabIndex={0} aria-label={`Cohorte · ${ticket}`} aria-busy={busy} onKeyDown={onKeyDown}>
      <WaitingCardHead kind={kind} phase={f.phase} age={age} ticket={compact ? undefined : ticket} title={title} context={context} clampMore={clampMore}>
        {kind === 'elsewhere' && <p className="cohorte-card__driven">{drivenByLine(state.waiting)}</p>}
        {failure && (clampMore ? <ClampedText text={failure} className="cohorte-card__context" more={clampMore} /> : <p className="cohorte-card__context">{failure}</p>)}
      </WaitingCardHead>
      {choices.length > 0 && (
        <QuestionChoices questions={choices} picks={picks} onPick={pick} disabled={busy || stripOpen} readOnly={atTerminal} />
      )}
      {texts.map((line, i) => (
        <p key={i} className="cohorte-card__text">
          {line}
        </p>
      ))}
      {permission && <PermissionAsk ask={permission} command={kind === 'lead' ? permissionCommand(ticket, root) : null} />}
      {asked && (
        <div className="cohorte-card__asked">
          {/* the heading already says "The lead asks" */}
          {kind !== 'lead' && <p className="cohorte-card__asked-label">The agent asks</p>}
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
      {kind === 'cp1' && (
        <LeadDecisions
          decisions={leadDecisions(f)}
          now={now}
          onRead={compact ? () => openFeature(root, ticket) : undefined}
          action={
            f.spec && (
              <button type="button" className="lead-decisions__read" title={f.spec} onClick={spec.open}>
                Open the spec
              </button>
            )
          }
        />
      )}
      {spec.error && (
        <p className="cohorte-card__error" role="alert">
          {spec.error}
        </p>
      )}
      {takesNote(actions) ? (
        <div className="cohorte-card__answer">
          <textarea
            className="cohorte-card__reply"
            aria-label={`Reply on ${ticket}`}
            placeholder={placeholderFor(kind)}
            rows={compact ? 2 : 3}
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="cohorte-card__answer-foot">
            {rule && <span className="cohorte-card__rule">{rule}</span>}
            <div className="cohorte-card__actions">{buttons}</div>
          </div>
        </div>
      ) : (
        actions.length > 0 && <div className="cohorte-card__actions cohorte-card__actions--end">{buttons}</div>
      )}
      {lock && lockName && actions.some((a) => a.run.mode === 'confirm') && (
        <p className="cohorte-card__lock">
          {confirmLockLine(lockName(lock.ticket))}{' '}
          <Button size="sm" variant="ghost" onClick={() => focusStrip(root)}>
            Go to it
          </Button>
        </p>
      )}
      {error && (
        <p className="cohorte-card__error" role="alert">
          {error}
        </p>
      )}
      {stripOpen && <ConfirmStrip root={root} />}
    </section>
  );
}
