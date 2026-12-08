// orchestrator-session FR-25 — the New task dialog's Orchestrator mode (Figma 62
// · New orchestrator `335:30944`, light L62 `335:32207`): the goal, the name,
// the scope chips, the orchestrator model, the three limits, the child default
// chips and the three guardrails, then `Start orchestrator ⌘⏎`.
//
// `session_create` carries `orchestrator`; on success the goal is sent as the
// first message (FR-4) through the same path as a task's prompt, so a send
// failure surfaces exactly as it does there — the session stays, the text lands
// in its composer draft.

import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AppError, PermissionMode, SessionMeta } from '../../../contract/common';
import { DEFAULT_ACCOUNT_ID } from '../../../contract/multi-account';
import { ORCHESTRATOR_MAX_PARALLEL, ORCHESTRATOR_MAX_SESSIONS } from '../../../contract/orchestrator-session';
import { accountIdForSessionCreate, modelPickerProviderHeading } from '../../lib/account-selection';
import { sessionCreate } from '../../lib/api';
import { useModelCatalog } from '../../lib/hooks/useModelCatalog';
import { useMounted } from '../../lib/hooks/useMounted';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { ModelCatalogStatus } from '../../ui/ModelCatalogStatus';
import { Switch } from '../../ui/Switch';
import { LimitStepper } from '../orchestrator/LimitStepper';
import { formatTokens, isApproveChord, limitsError, stepInRange, stepTokenBudget } from '../orchestrator/orchestrator';
import { sendFirstPrompt } from './first-prompt';
import ModelPicker from './ModelPicker';
import { defaultOrchestratorForm, nameFromGoal, orchestratorConfig, orchestratorFormError, toggleScope, type OrchestratorForm } from './new-orchestrator';
import { permissionRows } from './run-settings';
import { submitErrorBanner } from './worktree';

export function NewOrchestratorForm({ onClose, onCreated }: { onClose: () => void; onCreated: (meta: SessionMeta) => void }) {
  const projects = useStore((s) => s.projects);
  const activeProjectId = useStore((s) => s.activeProjectId);
  const accounts = useStore((s) => s.accounts);
  const current = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;
  const [form, setForm] = useState<OrchestratorForm>(() => defaultOrchestratorForm(current));
  const [nameTouched, setNameTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppError | null>(null);
  const openRef = useMounted();
  const goalRef = useRef<HTMLTextAreaElement>(null);

  // An orchestrator is a claude-code session (FR-1): its model comes from the default account's catalog.
  const catalogState = useModelCatalog(DEFAULT_ACCOUNT_ID);
  const { models, modelsLoading, modelId, setModelId } = catalogState;
  const providerHeading = modelPickerProviderHeading(accounts, DEFAULT_ACCOUNT_ID);
  useEffect(() => {
    if (modelId !== form.modelId) setForm((f) => ({ ...f, modelId }));
  }, [modelId, form.modelId]);

  // The scope can only be seeded once the project list has arrived.
  useEffect(() => {
    if (form.scope.length === 0 && current) setForm((f) => (f.scope.length === 0 ? { ...f, scope: [current.id] } : f));
  }, [current, form.scope.length]);

  useEffect(() => {
    goalRef.current?.focus();
  }, []);

  const set = <K extends keyof OrchestratorForm>(key: K, value: OrchestratorForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const limitsProblem = limitsError(form.limits);
  const problem = orchestratorFormError(form, limitsProblem);
  const canStart = problem === null && !submitting && models.some((m) => m.id === form.modelId);
  const scopeProjects = form.scope.map((id) => projects.find((p) => p.id === id)).filter((p): p is NonNullable<typeof p> => p !== undefined);
  const addable = useMemo(() => projects.filter((p) => !form.scope.includes(p.id) && p.rootExists), [projects, form.scope]);
  const firstRoot = scopeProjects[0]?.root ?? '';

  const submit = async () => {
    if (!canStart || !scopeProjects[0]) return;
    setSubmitting(true);
    setSubmitError(null);
    const config = orchestratorConfig(form);
    const res = await sessionCreate({
      cwd: firstRoot,
      name: form.name.trim(),
      modelId: form.modelId,
      projectId: scopeProjects[0].id,
      accountId: accountIdForSessionCreate(DEFAULT_ACCOUNT_ID),
      orchestrator: config,
    }).catch(() => null);
    // FR-4: the goal is the first message, right after creation.
    if (res?.ok) void sendFirstPrompt(res.data.id, config.goal);
    if (!openRef.current) {
      if (res?.ok) onCreated(res.data);
      return;
    }
    setSubmitting(false);
    if (res?.ok) {
      onCreated(res.data);
      onClose();
    } else {
      setSubmitError(res ? submitErrorBanner(res.error) : { code: 'INTERNAL', message: 'Could not reach the core.' });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (canStart && isApproveChord(e)) {
        e.preventDefault();
        void submit();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const defaults = form.childDefaults;
  const setDefaults = (patch: Partial<typeof defaults>) => setForm((f) => ({ ...f, childDefaults: { ...f.childDefaults, ...patch } }));
  const displayName = form.name.trim() || 'the orchestrator';

  return (
    <>
      <div className="new-task__body">
        <label className="new-task__field">
          <span className="new-task__label">What is the goal?</span>
          <textarea
            ref={goalRef}
            className="new-task__prompt"
            value={form.goal}
            placeholder="Ship 0.47: fix the OAuth retry bug in orbit-api and billing, update the changelog, then run e2e…"
            onChange={(e) => {
              const goal = e.target.value;
              setForm((f) => ({ ...f, goal, ...(nameTouched ? {} : { name: nameFromGoal(goal) }) }));
            }}
          />
        </label>

        <label className="new-task__field">
          <span className="new-task__label">Name</span>
          <input
            className="new-task__input"
            value={form.name}
            placeholder="release-0.47"
            onChange={(e) => {
              set('name', e.target.value);
              setNameTouched(true);
            }}
          />
        </label>

        <div className="new-task__pair">
          <div className="new-task__field new-task__field--grow">
            <span className="new-task__label">Scope — projects it may spawn into</span>
            <div className="new-orch__scope">
              {scopeProjects.map((p) => (
                <span key={p.id} className="new-orch__scope-chip">
                  {p.name}
                  <button type="button" className="new-orch__scope-x" aria-label={`Remove ${p.name} from the scope`} onClick={() => set('scope', toggleScope(form.scope, p.id))}>
                    <X size={10} aria-hidden />
                  </button>
                </span>
              ))}
              {addable.length > 0 && (
                <span className="new-orch__scope-add">
                  + add
                  <select
                    aria-label="Add a project to the scope"
                    className="new-task__select-native"
                    value=""
                    onChange={(e) => e.target.value && set('scope', toggleScope(form.scope, e.target.value))}
                  >
                    <option value="" />
                    {addable.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </span>
              )}
            </div>
          </div>
          <div className="new-task__field new-task__field--model">
            <span className="new-task__label">Orchestrator model</span>
            <ModelPicker models={models} modelId={modelId} loading={modelsLoading} onChange={setModelId} providerHeading={providerHeading} />
            <ModelCatalogStatus state={catalogState} />
          </div>
        </div>

        <div className="new-task__field">
          <span className="new-task__label">Sessions it spawns</span>
          <div className="new-orch__limits">
            <LimitStepper
              label="Max in parallel"
              value={String(form.limits.maxParallel)}
              onStep={(d) => set('limits', { ...form.limits, maxParallel: stepInRange(form.limits.maxParallel, d, ORCHESTRATOR_MAX_PARALLEL) })}
            />
            <LimitStepper
              label="Max sessions"
              value={String(form.limits.maxSessions)}
              onStep={(d) => set('limits', { ...form.limits, maxSessions: stepInRange(form.limits.maxSessions, d, ORCHESTRATOR_MAX_SESSIONS) })}
            />
            <LimitStepper
              label="Token budget"
              value={form.limits.tokenBudget === null ? '—' : formatTokens(form.limits.tokenBudget)}
              onStep={(d) => set('limits', { ...form.limits, tokenBudget: stepTokenBudget(form.limits.tokenBudget, d) })}
            />
          </div>
          <div className="new-orch__defaults">
            <label className="new-orch__chip">
              <span className="new-orch__chip-label">Model</span>
              <select className="new-orch__chip-select" value={defaults.model ?? ''} onChange={(e) => setDefaults({ model: e.target.value || undefined })}>
                <option value="">project default</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="new-orch__chip">
              <span className="new-orch__chip-label">Permissions</span>
              <select
                className="new-orch__chip-select"
                value={defaults.permissionMode ?? ''}
                onChange={(e) => setDefaults({ permissionMode: (e.target.value || undefined) as PermissionMode | undefined })}
              >
                <option value="">project default</option>
                {permissionRows().map((row) => (
                  <option key={row.mode} value={row.mode}>
                    {row.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="new-orch__chip" onClick={() => setDefaults({ worktree: !defaults.worktree })}>
              <span className="new-orch__chip-label">Where</span>
              {defaults.worktree ? 'own worktree each' : 'project checkout'}
            </button>
            <button type="button" className="new-orch__chip" onClick={() => setDefaults({ allowGit: !defaults.allowGit })}>
              <span className="new-orch__chip-label">Git</span>
              {defaults.allowGit ? 'allowed' : 'ask'}
            </button>
            {defaults.worktree && (
              <label className="new-orch__chip">
                <span className="new-orch__chip-label">Base</span>
                <input
                  className="new-orch__chip-input"
                  value={defaults.baseRef ?? ''}
                  placeholder="project default"
                  onChange={(e) => setDefaults({ baseRef: e.target.value || undefined })}
                />
              </label>
            )}
          </div>
          <span className="new-task__note">Each spawned session shows up in your roster under {displayName}, like any other.</span>
        </div>

        <div className="new-orch__guards" role="group" aria-label="Guardrails">
          <GuardRow
            title="Ask before spawning"
            text="Shows the plan and the exact francois argv; nothing starts until you approve."
            on={form.askBeforeSpawn}
            onChange={(v) => set('askBeforeSpawn', v)}
          />
          <GuardRow
            title="Approvals come to you"
            text="A child blocked on a tool call goes to Needs you — never auto-answered by the orchestrator."
            on
            locked
          />
          <GuardRow
            title="Let sessions spawn sessions"
            text={`Off: only ${displayName} can spawn. Keeps the tree one level deep.`}
            on={form.allowNested}
            onChange={(v) => set('allowNested', v)}
          />
        </div>
      </div>

      <div className="new-task__footer">
        <span className={submitError ? 'new-task__footer-note new-task__footer-note--error' : 'new-task__footer-note'}>
          {submitError ? submitError.message : (problem ?? 'Every spawn goes through the francois CLI')}
        </span>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" shortcut="⌘⏎" onClick={() => void submit()} disabled={!canStart} busy={submitting}>
          Start orchestrator
        </Button>
      </div>
    </>
  );
}

/** One guardrail row. `locked` shows the switch on and refuses to change it (frame 62: "Always on"). */
function GuardRow({ title, text, on, onChange, locked = false }: { title: string; text: string; on: boolean; onChange?: (v: boolean) => void; locked?: boolean }) {
  return (
    <div className="new-orch__guard" title={locked ? 'Always on' : undefined}>
      <div className="new-orch__guard-text">
        <span className="new-orch__guard-title">{title}</span>
        <span className="new-orch__guard-desc">{text}</span>
      </div>
      <Switch on={on} onChange={(v) => !locked && onChange?.(v)} label={locked ? `${title} (always on)` : title} className={locked ? 'new-orch__switch--locked' : undefined} />
    </div>
  );
}
