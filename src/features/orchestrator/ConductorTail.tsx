// orchestrator-session — what the Conductor appends after its last turn (frames
// 60/61): the spawn group (one row per step), the CLI hint line, the
// routed-to-you notice for a child blocked on the user, and — while a plan is
// proposed — the approval card.

import { useElapsedClock } from '../../lib/hooks/useElapsedClock';
import { formatRelativeTime } from '../../../contract/fleet-board';
import type { SessionMeta } from '../../../contract/common';
import type { OrchestratorConfig, OrchestratorState, PlanStep } from '../../../contract/orchestrator-session';
import { Button } from '../../ui/Button';
import { StateIcon } from '../../ui/StateIcon';
import { formatTokens, planSummary, plural, stepGlyph, stepView } from './orchestrator';
import { openSession } from './useOrchestrator';
import type { DraftPlan } from './useDraftPlan';
import { useStore } from '../../lib/store';

export function ConductorTail({
  state,
  config,
  childSessions,
  draft,
}: {
  state: OrchestratorState;
  config: OrchestratorConfig;
  childSessions: readonly SessionMeta[];
  draft: DraftPlan;
}) {
  const plan = state.plan;
  const byId = new Map(childSessions.map((c) => [c.id, c]));
  const blocked = childSessions.find((c) => c.status === 'awaiting_approval' || c.status === 'awaiting_input');
  return (
    <div className="orch-tail">
      {plan && plan.state !== 'proposed' && plan.state !== 'withdrawn' && (
        <div className={plan.state === 'denied' ? 'orch-spawns orch-spawns--denied' : 'orch-spawns'}>
          {plan.steps.map((step) => (
            <SpawnRow key={step.index} step={step} child={step.sessionId ? byId.get(step.sessionId) : undefined} />
          ))}
        </div>
      )}
      {plan && plan.steps[0]?.argvPreview && (
        <div className="orch-tail__cli truncate" title={plan.steps.map((s) => s.argvPreview).join('\n')}>
          {plan.steps[0].argvPreview}
          {plan.steps.length > 1 ? ` ×${plan.steps.length}` : ''}
        </div>
      )}
      {blocked && (
        <div className="orch-routed" role="status">
          <div className="orch-routed__head">
            <StateIcon kind={blocked.status === 'awaiting_input' ? 'question' : 'approval'} size={12} />
            <span className="orch-routed__name">{blocked.name} needs you</span>
            <span className="app-flex-spacer" />
            <Button size="sm" variant="ghost" onClick={() => openSession(blocked.id)}>
              Open
            </Button>
          </div>
          <div className="orch-routed__text">Approvals never go to the orchestrator — it keeps the other sessions moving while this one waits.</div>
        </div>
      )}
      {plan?.state === 'proposed' && <PlanApprovalCard state={state} config={config} draft={draft} />}
      {plan?.state === 'withdrawn' && <div className="orch-tail__note">Plan withdrawn.</div>}
      {plan?.state === 'denied' && <div className="orch-tail__note">Plan denied.</div>}
    </div>
  );
}

function SpawnRow({ step, child }: { step: PlanStep; child: SessionMeta | undefined }) {
  const view = stepView(step, child);
  const project = useStore((s) => s.projects.find((p) => p.id === step.projectId)?.name ?? step.projectId);
  return (
    <div className="orch-spawns__row">
      <span className="orch-spawns__verb">{step.state === 'spawned' ? 'Spawn' : 'Queue'}</span>
      <span className="orch-spawns__name truncate">{step.name}</span>
      <span className="orch-spawns__where truncate">
        {project}
        {step.branch ? ` · ${step.branch}` : ''}
      </span>
      <span className="app-flex-spacer" />
      <StateIcon kind={stepGlyph(view)} size={12} />
      <span className="orch-spawns__state">{view === 'running' ? 'running' : view}</span>
    </div>
  );
}

/** Frame 61 — `Spawn N sessions?` with its chips, the argv preview and Approve & spawn ⌘⏎ · Edit plan · Deny. */
function PlanApprovalCard({ state, config, draft }: { state: OrchestratorState; config: OrchestratorConfig; draft: DraftPlan }) {
  const plan = state.plan!;
  const now = useElapsedClock(true, 30_000);
  const n = draft.drafts.length;
  const defaults = config.childDefaults;
  const chips: Array<[string, string]> = [
    ['Model', defaults.model ?? 'project default'],
    ['Permissions', defaults.permissionMode ?? 'project default'],
    ['Parallel', String(config.limits.maxParallel)],
    ['Budget', config.limits.tokenBudget === null ? 'none' : `${formatTokens(config.limits.tokenBudget)} tokens`],
    ['Git', defaults.allowGit ? 'allowed' : 'ask'],
  ];
  return (
    <div className="orch-approval" role="group" aria-label="Plan approval">
      <div className="orch-approval__head">
        <StateIcon kind="approval" size={13} />
        <span className="orch-approval__title">Spawn {plural(n, 'session')}?</span>
        <span className="app-flex-spacer" />
        <span className="orch-approval__age">{formatRelativeTime(plan.proposedAt, now)}</span>
      </div>
      <div className="orch-approval__summary">
        {planSummary(plan, config.limits.maxParallel)} {defaults.worktree ? 'Each gets its own worktree; nothing merges without you.' : ''}
      </div>
      <div className="orch-approval__chips">
        {chips.map(([label, value]) => (
          <span key={label} className="orch-chip">
            <span className="orch-chip__label">{label}</span>
            <span className="orch-chip__value">{value}</span>
          </span>
        ))}
      </div>
      <pre className="orch-approval__argv">{plan.steps.map((s) => `$ ${s.argvPreview}`).join('\n')}</pre>
      {(draft.problem || draft.error) && (
        <div className="orch-approval__problem">
          {draft.error ?? (draft.problem!.step > 0 ? `Step ${draft.problem!.step}: ${draft.problem!.message}` : draft.problem!.message)}
        </div>
      )}
      <div className="orch-approval__actions">
        <Button
          variant="attention"
          shortcut="⌘⏎"
          disabled={draft.problem !== null}
          busy={draft.busy}
          onClick={() => void draft.decide('approve')}
        >
          Approve &amp; spawn
        </Button>
        <Button onClick={draft.requestEdit} disabled={draft.busy}>
          Edit plan
        </Button>
        <span className="app-flex-spacer" />
        <Button variant="ghost" disabled={draft.busy} onClick={() => void draft.decide('deny')}>
          Deny
        </Button>
      </div>
    </div>
  );
}
