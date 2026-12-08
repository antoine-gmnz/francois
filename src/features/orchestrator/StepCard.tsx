// orchestrator-session — one live Fleet card (frame 60). Variants by StepView:
//   running    cyan time, the tool in flight, diff + context foot, Open
//   needs-you  violet tint, the ask, inline Allow · Deny (permissions_decide, the UI path — FR-16)
//   done       green, the last word, Review (opens the child's DIFF)
//   queued     dashed outline, `after i · j`, "Starts when … finish", Start now
//   blocked    dashed, "Dependency failed", Start now
//   failed     danger text with the spawn error
//   removed    a muted "removed" label (§7: the child was removed by the user)

import { useState } from 'react';
import type { PermissionDecision, SessionId, SessionMeta } from '../../../contract/common';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { PlanStep } from '../../../contract/orchestrator-session';
import { orchestratorStartStep, permissionsDecide } from '../../lib/api';
import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { permissionActions, writesRule } from '../../lib/permission-actions';
import { requestReplyPending, submitRequestReply } from '../../lib/request-replies';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Meter } from '../../ui/Meter';
import { StateIcon } from '../../ui/StateIcon';
import { dependsLabel, formatTokens, stepGlyph, stepView, waitsLine, type StepView } from './orchestrator';
import { openSession } from './useOrchestrator';

export function StepCard({
  orchestratorId,
  step,
  steps,
  child,
  denied,
}: {
  orchestratorId: SessionId;
  step: PlanStep;
  steps: readonly PlanStep[];
  child: SessionMeta | undefined;
  denied: boolean;
}) {
  const view: StepView = denied ? 'draft' : stepView(step, child);
  const project = useStore((s) => s.projects.find((p) => p.id === step.projectId)?.name ?? step.projectId);
  const branch = child?.worktree?.branch ?? step.branch ?? null;
  const live = view === 'running' || view === 'needs-you' || view === 'done' || view === 'errored';
  const dashed = view === 'queued' || view === 'blocked' || view === 'draft';
  const classNames = ['orch-card', `orch-card--${view}`];
  if (dashed) classNames.push('orch-card--dashed');

  return (
    <div
      className={classNames.join(' ')}
      tabIndex={0}
      data-session={child?.id}
      aria-label={`${step.index} ${step.name}: ${view}`}
    >
      <div className="orch-card__head">
        <StateIcon kind={stepGlyph(view)} size={13} />
        <span className="orch-card__name truncate">{step.name}</span>
        <span className="orch-card__where truncate">
          {project}
          {branch ? ` · ${branch}` : ''}
        </span>
        <span className="app-flex-spacer" />
        {dashed && step.dependsOn.length > 0 && <span className="orch-card__after">{dependsLabel(step.dependsOn)}</span>}
        {child && live && <CardTime child={child} view={view} />}
        {view === 'removed' && <span className="orch-card__removed">removed</span>}
      </div>
      <div className="orch-card__brief">{step.brief}</div>
      {child && live && <Activity child={child} view={view} />}
      {view === 'queued' && <ClockLine text={waitsLine(step, steps)} />}
      {view === 'blocked' && <div className="orch-card__danger">Dependency failed</div>}
      {view === 'failed' && <div className="orch-card__danger">{step.error ?? 'Spawn failed.'}</div>}
      <Foot orchestratorId={orchestratorId} step={step} child={child} view={view} />
    </div>
  );
}

function CardTime({ child, view }: { child: SessionMeta; view: StepView }) {
  const running = view === 'running';
  const now = useElapsedClock(running);
  const since = useStore((s) => s.runningSince.get(child.id));
  const at = running ? (since ?? child.lastActivityAt) : child.lastActivityAt;
  const label = view === 'done' ? `done ${formatRelativeTime(at, running ? now : Date.now())}` : formatRelativeTime(at, running ? now : Date.now());
  return <span className={`orch-card__time orch-card__time--${view}`}>{label}</span>;
}

function ClockLine({ text }: { text: string }) {
  return <div className="orch-card__clock">{text}</div>;
}

/** The activity box: the tool in flight, the parked ask, or the last word. */
function Activity({ child, view }: { child: SessionMeta; view: StepView }) {
  const activity = useStore((s) => s.sessionActivity.get(child.id));
  const ask = useStore((s) => (view === 'needs-you' ? s.pendingAsk.get(child.id) : undefined));
  const text =
    view === 'needs-you'
      ? ask
        ? `$ ${ask.ask.summary || ask.ask.toolName}`
        : child.status === 'awaiting_input'
          ? 'Asked you a question.'
          : 'Waiting on an approval.'
      : view === 'errored'
        ? child.errorMessage || 'The turn failed.'
        : view === 'done'
          ? 'Done.'
          : (activity ?? 'Working…');
  return <div className={view === 'errored' ? 'orch-card__activity orch-card__activity--danger truncate' : 'orch-card__activity truncate'}>{text}</div>;
}

function Foot({ orchestratorId, step, child, view }: { orchestratorId: SessionId; step: PlanStep; child: SessionMeta | undefined; view: StepView }) {
  const derived = useStore((s) => (child ? s.derived.get(child.id) : undefined));
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const startNow = () => {
    setStarting(true);
    setStartError(null);
    void orchestratorStartStep(orchestratorId, step.index)
      .then((res) => {
        if (res.ok) useOrchestratorStore.getState().apply(res.data);
        else setStartError(res.error.message);
      })
      .catch(() => setStartError('Could not reach the core.'))
      .finally(() => setStarting(false));
  };

  if (view === 'queued' || view === 'blocked') {
    return (
      <div className="orch-card__foot">
        {startError && <span className="orch-card__danger truncate">{startError}</span>}
        <span className="app-flex-spacer" />
        <Button size="sm" variant="ghost" busy={starting} onClick={startNow} title="Spawn this step now — ignores dependencies and pause">
          Start now
        </Button>
      </div>
    );
  }
  if (!child || view === 'removed' || view === 'draft') return null;

  const used = child.contextUsedTokens;
  const limit = child.contextLimitTokens;
  return (
    <div className="orch-card__foot" onClick={(e) => e.stopPropagation()}>
      {derived?.addedLines != null && derived.deletedLines != null && (
        <>
          <span className="orch-card__add">+{derived.addedLines}</span>
          <span className="orch-card__del">−{derived.deletedLines}</span>
        </>
      )}
      {derived?.fileCount != null && derived.fileCount > 0 && (
        <span className="orch-card__files">
          {derived.fileCount} file{derived.fileCount === 1 ? '' : 's'}
        </span>
      )}
      {limit > 0 && view !== 'done' && (
        <span className="orch-card__context" title={`${used} of ${limit} context tokens`}>
          <Meter fraction={used / limit} width={26} />
          {formatTokens(used)}
        </span>
      )}
      <span className="app-flex-spacer" />
      {view === 'needs-you' ? (
        <InlineDecide child={child} />
      ) : view === 'done' ? (
        <Button size="sm" variant="ghost" onClick={() => openSession(child.id, 'diff')}>
          Review
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => openSession(child.id)}>
          Open
        </Button>
      )}
    </div>
  );
}

/** Allow · Deny on the card — the same once-only decisions as the roster's ask card. */
function InlineDecide({ child }: { child: SessionMeta }) {
  const parked = useStore((s) => s.pendingAsk.get(child.id));
  const [inFlight, setInFlight] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!parked) {
    return (
      <Button size="sm" variant="ghost" onClick={() => openSession(child.id)}>
        Open
      </Button>
    );
  }
  const writable = requestReplyPending(child, parked.blockId);
  const actions = permissionActions(parked.ask.allowedDecisions).filter((a) => !writesRule(a.decision));
  const decide = (decision: PermissionDecision) => {
    if (inFlight || !writable) return;
    setInFlight(true);
    setFailed(null);
    void submitRequestReply(
      useStore.getState().sessions.find((s) => s.id === child.id),
      parked.blockId,
      () => permissionsDecide(child.id, parked.blockId, decision, 'local'),
    ).then((res) => {
      setInFlight(false);
      if (!res.ok) setFailed(res.error.message);
    });
  };
  return (
    <>
      {failed && <span className="orch-card__danger truncate">{failed}</span>}
      {actions.map((action) => (
        <Button
          key={action.decision}
          size="sm"
          variant={action.allow ? 'attention' : 'secondary'}
          title={action.label}
          disabled={inFlight || !writable}
          onClick={() => decide(action.decision)}
        >
          {action.short}
        </Button>
      ))}
    </>
  );
}
