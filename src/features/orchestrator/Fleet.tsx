// orchestrator-session — the FLEET column (frames 60/61): a header with the state
// counts and the Parallel / Tokens meters (Tokens opens the limits popover), the
// budget banner, then one card per plan step — or, while a plan is proposed, the
// editable draft cards. ↑/↓ moves the card focus, Enter opens the focused child.

import { useState, type KeyboardEvent } from 'react';
import type { SessionId, SessionMeta } from '../../../contract/common';
import type { OrchestratorConfig, OrchestratorState } from '../../../contract/orchestrator-session';
import { Meter } from '../../ui/Meter';
import { StateIcon } from '../../ui/StateIcon';
import { DraftPlanList } from './DraftPlanList';
import { LimitsPopover } from './LimitsPopover';
import { fleetCounts, fraction, plural, projectCount, tokensLabel } from './orchestrator';
import { StepCard } from './StepCard';
import type { DraftPlan } from './useDraftPlan';
import { openSession } from './useOrchestrator';

export function Fleet({
  sessionId,
  state,
  error,
  config,
  childSessions,
  draft,
}: {
  sessionId: SessionId;
  state: OrchestratorState | undefined;
  error: string | undefined;
  config: OrchestratorConfig | undefined;
  childSessions: readonly SessionMeta[];
  draft: DraftPlan;
}) {
  if (!state || !config) {
    return (
      <section className="orch__fleet" aria-label="Fleet">
        <div className="orch-fleet__empty">{error ?? 'Loading the fleet…'}</div>
      </section>
    );
  }
  const plan = state.plan;
  if (plan?.state === 'proposed') {
    return (
      <section className="orch__fleet" aria-label="Proposed plan">
        <div className="orch-fleet__head">
          <span className="orch-fleet__title">Proposed plan</span>
          <span className="orch-fleet__meta">
            {plural(draft.drafts.length, 'session')} · {plural(projectCount(plan), 'project')} · draft
          </span>
          <span className="app-flex-spacer" />
          <span className="orch-fleet__hint">Drag to reorder · ⌫ drops a step</span>
        </div>
        <DraftPlanList config={config} draft={draft} />
      </section>
    );
  }
  return <LiveFleet sessionId={sessionId} state={state} config={config} childSessions={childSessions} />;
}

function LiveFleet({
  sessionId,
  state,
  config,
  childSessions,
}: {
  sessionId: SessionId;
  state: OrchestratorState;
  config: OrchestratorConfig;
  childSessions: readonly SessionMeta[];
}) {
  const [limitsOpen, setLimitsOpen] = useState(false);
  const plan = state.plan;
  // A denied plan stays on screen, greyed, until the next proposal (§7); a withdrawn one disappears.
  const steps = !plan || plan.state === 'withdrawn' ? [] : plan.state === 'denied' ? plan.steps : plan.steps.filter((s) => s.state !== 'dropped');
  const byId = new Map(childSessions.map((c) => [c.id, c]));
  const counts = fleetCounts(steps, byId);
  const { maxParallel, tokenBudget } = config.limits;

  // ↑/↓ walk the cards, Enter opens the focused child (design brief §Keyboard).
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('.orch-card')];
    const at = cards.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = at < 0 ? 0 : Math.min(cards.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
      cards[next]?.focus();
    } else if (e.key === 'Enter' && at >= 0) {
      const id = cards[at].dataset.session;
      if (id) {
        e.preventDefault();
        openSession(id);
      }
    }
  };

  return (
    <section className="orch__fleet" aria-label="Fleet">
      <div className="orch-fleet__head">
        {counts.running > 0 && (
          <span className="orch-count orch-count--running">
            <StateIcon kind="running" size={12} /> {counts.running} running
          </span>
        )}
        {counts.needsYou > 0 && (
          <span className="orch-count orch-count--attention">
            <StateIcon kind="approval" size={12} /> {counts.needsYou} needs you
          </span>
        )}
        {counts.done > 0 && (
          <span className="orch-count orch-count--done">
            <StateIcon kind="done" size={12} /> {counts.done} done
          </span>
        )}
        {counts.queued > 0 && (
          <span className="orch-count">
            <StateIcon kind="pending" size={12} /> {counts.queued} queued
          </span>
        )}
        {state.paused && <span className="orch-count">Paused</span>}
        <span className="app-flex-spacer" />
        <span className="orch-meter" title={`${state.liveChildren} live of ${maxParallel} in parallel · ${state.spawnedTotal} of ${config.limits.maxSessions} sessions spawned`}>
          <span className="orch-meter__label">Parallel</span>
          <Meter fraction={fraction(state.liveChildren, maxParallel)} width={36} />
          <span className="orch-meter__value">
            {state.liveChildren} / {maxParallel}
          </span>
        </span>
        <span className="orch-meter-anchor">
          <button
            type="button"
            className={state.budgetReached ? 'orch-meter orch-meter--button orch-meter--attention' : 'orch-meter orch-meter--button'}
            title="Edit the limits"
            aria-expanded={limitsOpen}
            onClick={() => setLimitsOpen((o) => !o)}
          >
            <span className="orch-meter__label">Tokens</span>
            <Meter fraction={fraction(state.tokensUsed, tokenBudget)} width={36} tone={state.budgetReached ? 'attention' : 'default'} />
            <span className="orch-meter__value">{tokensLabel(state, tokenBudget)}</span>
          </button>
          {limitsOpen && <LimitsPopover sessionId={sessionId} limits={config.limits} onClose={() => setLimitsOpen(false)} />}
        </span>
      </div>

      {state.budgetReached && (
        <div className="orch-banner" role="status">
          <StateIcon kind="approval" size={12} />
          <span>Budget reached — no new sessions.</span>
          <button type="button" className="orch-banner__link" onClick={() => setLimitsOpen(true)}>
            Raise budget
          </button>
        </div>
      )}

      {steps.length === 0 ? (
        <div className="orch-fleet__empty">
          {plan?.state === 'withdrawn' ? 'Withdrawn — the orchestrator will propose again.' : 'No plan yet — the orchestrator will propose one.'}
        </div>
      ) : (
        <div className={plan?.state === 'denied' ? 'orch-fleet__list orch-fleet__list--denied' : 'orch-fleet__list'} onKeyDown={onListKey}>
          {plan?.state === 'denied' && <div className="orch-fleet__denied">Denied</div>}
          {steps.map((step) => (
            <div key={step.index} className="orch-fleet__item">
              <span className="orch-fleet__index">{step.index}</span>
              <StepCard
                orchestratorId={sessionId}
                step={step}
                steps={steps}
                child={step.sessionId ? byId.get(step.sessionId) : undefined}
                denied={plan?.state === 'denied'}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
