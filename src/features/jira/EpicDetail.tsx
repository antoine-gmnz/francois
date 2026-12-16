// jira-epic-cohorte FR-35, brief §72 / 72b / 72c / 72d — the right pane of the Epics tab: the epic's
// goal, its tickets with a checkbox (excluded ones faint, unticked, with their reason), *How to work
// it*, and the conductor's settings. An epic already conducted shows its orchestrator and where each
// ticket is instead (72c). Pure presentation: EpicPicker owns the state.

import type { ModelInfo } from '../../../contract/common';
import type { EpicChild, JiraEpicDetail } from '../../../contract/jira-epic-cohorte';
import type { FleetStep } from '../../../contract/orchestrator';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Radio } from '../../ui/Radio';
import { StateIcon } from '../../ui/StateIcon';
import ModelPicker from '../sessions/ModelPicker';
import { MAX_EPIC_TICKETS, conductedState, conductedSummary, exclusionText, filedText, overLimit, takeCount } from './epic-picker';
import './epic-picker.css';

export interface EpicSettings {
  modelId: string;
  maxParallel: number;
  /** '' = no cost limit. */
  costLimit: string;
}

export interface EpicDetailProps {
  detail: JiraEpicDetail;
  chosen: ReadonlySet<string>;
  projectName: (id: string) => string | null;
  /** `cohorte <version> · <project>` under the cohorte option. */
  cohorteLine: string | null;
  settings: EpicSettings;
  models: ModelInfo[];
  providerHeading: string;
  modelsLoading: boolean;
  /** 72c: the orchestrator that conducts it, its fleet when known. */
  conducted: { name: string; since: string; costUsd: number | null; steps: readonly FleetStep[] } | null;
  locked: boolean;
  onToggle: (c: EpicChild) => void;
  onTicketByTicket: () => void;
  onSettings: (s: EpicSettings) => void;
  onRefresh: () => void;
}

const STATE_ICON = { merged: 'done', running: 'running', waiting: 'approval', queued: 'pending', failed: 'failed', out: 'pending' } as const;

export function EpicDetail(p: EpicDetailProps): JSX.Element {
  const { detail, chosen, conducted } = p;
  const takeableCount = detail.children.filter((c) => c.excluded === undefined).length;
  const over = takeableCount > MAX_EPIC_TICKETS;
  if (conducted) {
    const summary = conductedSummary(conducted.steps);
    return (
      <>
        <div className="epic-detail__conducted">
          <StateIcon kind="running" size={13} />
          <span className="epic-detail__conducted-name">{conducted.name} conducts this epic</span>
          <span className="epic-detail__gap" />
          <span className="epic-detail__mono">
            {conducted.since}
            {conducted.costUsd !== null && ` · $${conducted.costUsd.toFixed(2)}`}
          </span>
        </div>
        <div className="epic-detail__section-head">
          <span className="ticket-task__eyebrow">Its tickets</span>
          {summary.line && <span className="epic-detail__mono">{summary.line}</span>}
        </div>
        <ul className="epic-detail__children" aria-label="Its tickets">
          {detail.children.map((c) => {
            const st = conductedState(c, conducted.steps);
            return (
              <li key={c.ref.key} className={st.kind === 'out' ? 'epic-child epic-child--out' : 'epic-child'}>
                <StateIcon kind={STATE_ICON[st.kind]} size={13} />
                <span className="epic-child__key">{c.ref.key}</span>
                <span className="epic-child__summary truncate">{c.ref.summary}</span>
                <span className={`epic-child__state epic-child__state--${st.kind}`}>{st.text}</span>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  const set = (patch: Partial<EpicSettings>) => p.onSettings({ ...p.settings, ...patch });
  return (
    <>
      <span className="ticket-task__eyebrow">The epic</span>
      <div className="ticket-task__brief" tabIndex={0} aria-label="The epic">
        {detail.goal || detail.ref.summary}
      </div>

      <div className="epic-detail__section-head">
        <span className="ticket-task__eyebrow">Tickets it takes</span>
        <span className="epic-detail__mono">{takeCount(chosen, detail.children)}</span>
      </div>
      {over && (
        <p className="ticket-task__hint">
          An orchestrator takes {MAX_EPIC_TICKETS} tickets at most. The first {MAX_EPIC_TICKETS} in Jira order are ticked: untick one to take another.
        </p>
      )}
      <ul className="epic-detail__children" aria-label="Tickets it takes">
        {detail.children.map((c) => {
          const why = exclusionText(c, p.projectName);
          const limit = overLimit(chosen, c);
          const filed = filedText(c);
          const out = why !== null || limit;
          return (
            <li key={c.ref.key} className={out ? 'epic-child epic-child--out' : 'epic-child'}>
              <label className="epic-child__pick">
                <input type="checkbox" checked={chosen.has(c.ref.key)} disabled={out || p.locked} onChange={() => p.onToggle(c)} />
                <span className="epic-child__key">{c.ref.key}</span>
                <span className="epic-child__summary truncate" title={c.ref.summary}>
                  {c.ref.summary}
                  {why !== null && <span className="epic-child__why"> — {why}</span>}
                  {limit && <span className="epic-child__why"> — over the limit of {MAX_EPIC_TICKETS}</span>}
                  {why === null && !limit && filed !== null && <span className="epic-child__why"> — {filed}</span>}
                </span>
              </label>
              {c.excluded === 'cohorteReading' && (
                <Button size="sm" variant="ghost" onClick={p.onRefresh}>
                  Refresh
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {detail.truncated && <p className="ticket-task__hint">Showing the first {detail.children.length}</p>}
      {takeableCount === 0 && <p className="ticket-task__hint">No ticket of this epic can be taken. Each line says why.</p>}

      <span className="ticket-task__eyebrow">How to work it</span>
      <div className="epic-detail__ways" role="radiogroup" aria-label="How to work it">
        <button type="button" role="radio" aria-checked={false} className="epic-way" onClick={p.onTicketByTicket}>
          <span className="epic-way__head">
            <Radio on={false} />
            Ticket by ticket
          </span>
          <span className="epic-way__text">You pick each ticket up yourself, as a session or through cohorte, in the order you like.</span>
        </button>
        <div role="radio" aria-checked={takeableCount > 0} aria-disabled={takeableCount === 0} className={takeableCount > 0 ? 'epic-way epic-way--on' : 'epic-way epic-way--off'}>
          <span className="epic-way__head">
            <Radio on={takeableCount > 0} />
            <Icon name="cohorte" size={13} />
            Conduct the epic through cohorte
          </span>
          <span className="epic-way__text">
            An orchestrator proposes the order. Each ticket then runs through cohorte, and starts once what it waits on is merged. You still approve each plan, ship and merge.
          </span>
          {p.cohorteLine && <span className="epic-way__text">{p.cohorteLine}</span>}
        </div>
      </div>

      {takeableCount > 0 && (
        <div className="epic-detail__chips">
          <div className="epic-chip epic-chip--model">
            <span className="epic-chip__label">Conductor</span>
            <ModelPicker models={p.models} modelId={p.settings.modelId} loading={p.modelsLoading} providerHeading={p.providerHeading} onChange={(modelId) => set({ modelId })} />
          </div>
          <label className="epic-chip">
            <span className="epic-chip__label">Parallel</span>
            <input
              className="epic-chip__input"
              type="number"
              min={1}
              max={8}
              disabled={p.locked}
              value={p.settings.maxParallel}
              onChange={(e) => set({ maxParallel: Math.min(8, Math.max(1, Math.round(Number(e.target.value)) || 1)) })}
            />
          </label>
          <label className="epic-chip">
            <span className="epic-chip__label">Cost limit</span>
            <span className="epic-chip__unit">$</span>
            <input
              className="epic-chip__input epic-chip__input--wide"
              inputMode="decimal"
              placeholder="off"
              aria-label="Cost limit in dollars, empty for none"
              disabled={p.locked}
              value={p.settings.costLimit}
              onChange={(e) => set({ costLimit: e.target.value.replace(/[^0-9.]/g, '') })}
            />
          </label>
        </div>
      )}
    </>
  );
}
