// The New task modal's Orchestrator body + footer — orchestrator §8 "62 · New
// task modal" (Figma 335:30944, light 335:32207). NewTaskDialog owns the modal
// shell and the `Session | Orchestrator` segment and swaps this in for its own
// body; everything below the header is this component's. The pure half
// (defaults, limits, mapping, error routing) is orchestrator-form.ts.
//
// It owns its keys while mounted: ⌘⏎ starts, Escape closes an open menu first
// and the modal second (the dialog's own key handler stands down in this mode).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ClaudeRuntime, SessionMeta } from '../../../contract/common';
import { DEFAULT_ACCOUNT_ID, type AccountId } from '../../../contract/multi-account';
import { orchestratorCreate } from '../../lib/api';
import { useDismiss } from '../../lib/hooks/useDismiss';
import { useModelCatalog } from '../../lib/hooks/useModelCatalog';
import { useMounted } from '../../lib/hooks/useMounted';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Switch } from '../../ui/Switch';
import { DefaultChip, MenuOption } from './DefaultChip';
import {
  CHILD_GIT_OPTIONS,
  CHILD_PERMISSION_OPTIONS,
  CHILD_WHERE_OPTIONS,
  WSL_REFUSAL,
  canStepLimit,
  defaultOrchestratorForm,
  errorFieldOf,
  formatTokenBudget,
  nestedSpawnLine,
  orchestratorAccountId,
  rosterLine,
  scopeAddable,
  stepLimit,
  toCreateInput,
  validateOrchestratorForm,
  type FormErrors,
  type FormField,
  type LimitKey,
  type OrchestratorForm,
} from './orchestrator-form';
import './orchestrator-form.css';

type Menu = 'scope' | 'model' | 'permissions' | 'where' | 'git' | 'base';

export type { OrchestratorForm } from './orchestrator-form';

const NO_CLAUDE_ACCOUNT = 'An orchestrator needs a Claude Code account';

function isStartChord(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing;
}

export function OrchestratorBody({
  preferredAccountId,
  runtime,
  draft,
  onDraft,
  onClose,
  onCreated,
}: {
  /** The Session form's account: used when it is a Claude Code account (FR-2). */
  preferredAccountId: AccountId;
  /** The Session form's runtime (project default / its Runtime chip); WSL is refused (FR-2). */
  runtime: ClaudeRuntime;
  /** The last draft, kept by the dialog across Session | Orchestrator flips. */
  draft?: OrchestratorForm | null;
  onDraft?: (form: OrchestratorForm) => void;
  onClose: () => void;
  onCreated: (meta: SessionMeta) => void;
}) {
  const accounts = useStore((s) => s.accounts);
  const projects = useStore((s) => s.projects);
  const activeProjectId = useStore((s) => s.activeProjectId);
  const accountId = orchestratorAccountId(accounts, preferredAccountId);
  const catalog = useModelCatalog(accountId ?? DEFAULT_ACCOUNT_ID, draft?.modelId ?? '', accountId === null);
  const { models, modelsLoading, modelId, setModelId } = catalog;

  const [form, setForm] = useState<OrchestratorForm>(
    () =>
      draft ??
      defaultOrchestratorForm(activeProjectId && projects.some((p) => p.id === activeProjectId && p.rootExists) ? [activeProjectId] : []),
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [menu, setMenu] = useState<Menu | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const openRef = useMounted();
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const scopeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    goalRef.current?.focus();
  }, []);
  useEffect(() => {
    onDraft?.({ ...form, modelId });
  }, [form, modelId, onDraft]);
  useDismiss(scopeRef, { onOutsideClick: () => setMenu(null), enabled: menu === 'scope' });

  const update = (patch: Partial<OrchestratorForm>, field?: FormField) => {
    setForm((f) => ({ ...f, ...patch }));
    if (field) setErrors((e) => ({ ...e, [field]: undefined, form: undefined }));
  };
  const toggle = (m: Menu) => setMenu((cur) => (cur === m ? null : m));
  /** A child-default menu pick: apply it and close the menu. */
  const pick = (patch: Partial<OrchestratorForm>) => {
    update(patch, 'childDefaults');
    setMenu(null);
  };

  const isWsl = runtime === 'wsl';
  const canStart = !isWsl && accountId !== null && !modelsLoading && !submitting;

  const submit = async () => {
    if (!canStart || accountId === null) return;
    const withModel = { ...form, modelId };
    const invalid = validateOrchestratorForm(withModel, { runtime });
    if (Object.values(invalid).some(Boolean)) {
      setErrors(invalid);
      return;
    }
    setSubmitting(true);
    setErrors({});
    const res = await orchestratorCreate(toCreateInput(withModel, { accountId, runtime }));
    // FR-4: the core sends the goal as the first turn — nothing to send here.
    if (!openRef.current) {
      if (res.ok) onCreated(res.data);
      return;
    }
    setSubmitting(false);
    if (res.ok) {
      onCreated(res.data);
      onClose();
      return;
    }
    const slot = errorFieldOf(res.error);
    setErrors(slot ? { [slot]: res.error.message } : { form: res.error.message });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (menu) setMenu(null);
        else onClose();
      } else if (isStartChord(e)) {
        e.preventDefault();
        void submit();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const addable = scopeAddable(projects, form.scope);
  const selectedModel = models.find((m) => m.id === modelId);
  const childModel = models.find((m) => m.id === form.childModelId);
  const permissionLabel = CHILD_PERMISSION_OPTIONS.find((o) => o.value === form.childPermissionMode)?.label ?? form.childPermissionMode;

  const footerNote = isWsl ? WSL_REFUSAL : accountId === null ? NO_CLAUDE_ACCOUNT : 'Every spawn goes through the francois CLI';

  return (
    <>
      <div className="orch-form">
        <label className="orch-form__field">
          <span className="orch-form__label">What is the goal?</span>
          <textarea
            ref={goalRef}
            className={errors.goal ? 'orch-form__goal orch-form__goal--invalid' : 'orch-form__goal'}
            value={form.goal}
            placeholder="What should the sessions it spawns achieve together?"
            aria-invalid={!!errors.goal}
            onChange={(e) => update({ goal: e.target.value }, 'goal')}
          />
          <FieldError message={errors.goal} />
        </label>

        <label className="orch-form__field">
          <span className="orch-form__label">Name</span>
          <input
            className={errors.name ? 'orch-form__input orch-form__input--invalid' : 'orch-form__input'}
            value={form.name}
            placeholder="release-0.47"
            aria-invalid={!!errors.name}
            onChange={(e) => update({ name: e.target.value }, 'name')}
          />
          <FieldError message={errors.name} />
        </label>

        <div className="orch-form__pair">
          <div className="orch-form__field orch-form__field--grow">
            <span className="orch-form__label" id="orch-form-scope-label">
              Scope — projects it may spawn into
            </span>
            <div ref={scopeRef} className={errors.scope ? 'orch-form__scope orch-form__scope--invalid' : 'orch-form__scope'} aria-labelledby="orch-form-scope-label">
              {form.scope.map((id) => (
                <span key={id} className="orch-form__scope-chip">
                  <span className="orch-form__scope-name">{projectName(id)}</span>
                  <button
                    type="button"
                    className="orch-form__scope-remove"
                    aria-label={`Remove ${projectName(id)}`}
                    onClick={() => update({ scope: form.scope.filter((s) => s !== id) }, 'scope')}
                  >
                    <Icon name="x" size={10} />
                  </button>
                </span>
              ))}
              <button
                type="button"
                className="orch-form__scope-add"
                aria-haspopup="menu"
                aria-expanded={menu === 'scope'}
                disabled={addable.length === 0}
                onClick={() => toggle('scope')}
              >
                + add
              </button>
              {menu === 'scope' && (
                <div role="menu" aria-label="Add a project" className="orch-form__menu orch-form__menu--scope">
                  {addable.map((p) => (
                    <MenuOption
                      key={p.id}
                      onSelect={() => {
                        update({ scope: [...form.scope, p.id] }, 'scope');
                        setMenu(null);
                      }}
                    >
                      {p.name}
                    </MenuOption>
                  ))}
                </div>
              )}
            </div>
            <FieldError message={errors.scope} />
          </div>

          <div className="orch-form__field orch-form__field--model">
            <span className="orch-form__label">Orchestrator model</span>
            <div className="orch-form__select">
              <span className="orch-form__select-value">{selectedModel?.label ?? (modelsLoading ? 'Loading…' : 'No model')}</span>
              {selectedModel && selectedModel.id === catalog.catalog?.defaultModelId && <span className="orch-form__select-hint">default</span>}
              <Icon name="chevron-down" size={12} className="orch-form__select-caret" />
              <select
                aria-label="Orchestrator model"
                className="orch-form__select-native"
                value={modelId}
                disabled={modelsLoading || models.length === 0}
                onChange={(e) => {
                  setModelId(e.target.value);
                  setErrors((er) => ({ ...er, model: undefined }));
                }}
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <FieldError message={errors.model} />
          </div>
        </div>

        <div className="orch-form__spawned">
          <span className="orch-form__section">Sessions it spawns</span>
          <div className="orch-form__limits">
            <Stepper label="Max in parallel" limit="maxParallel" form={form} display={String(form.maxParallel)} onStep={(k, d) => update(stepLimit(form, k, d), 'limits')} />
            <Stepper label="Max sessions" limit="maxSessions" form={form} display={String(form.maxSessions)} onStep={(k, d) => update(stepLimit(form, k, d), 'limits')} />
            <Stepper label="Token budget" limit="tokenBudget" form={form} display={formatTokenBudget(form.tokenBudget)} onStep={(k, d) => update(stepLimit(form, k, d), 'limits')} />
          </div>
          <FieldError message={errors.limits} />

          <div className="orch-form__defaults">
            <DefaultChip label="Model" value={childModel?.label ?? 'project default'} open={menu === 'model'} onToggle={() => toggle('model')} onDismiss={() => setMenu(null)}>
              <MenuOption checked={form.childModelId === ''} onSelect={() => pick({ childModelId: '' })}>
                project default
              </MenuOption>
              {models.map((m) => (
                <MenuOption key={m.id} checked={form.childModelId === m.id} onSelect={() => pick({ childModelId: m.id })}>
                  {m.label}
                </MenuOption>
              ))}
            </DefaultChip>
            <DefaultChip label="Permissions" value={permissionLabel} open={menu === 'permissions'} onToggle={() => toggle('permissions')} onDismiss={() => setMenu(null)}>
              {CHILD_PERMISSION_OPTIONS.map((o) => (
                <MenuOption
                  key={o.value}
                  checked={form.childPermissionMode === o.value}
                  onSelect={() => pick({ childPermissionMode: o.value })}
                >
                  {o.label}
                </MenuOption>
              ))}
            </DefaultChip>
            <DefaultChip
              label="Where"
              value={form.childWorktree ? CHILD_WHERE_OPTIONS[0].label : CHILD_WHERE_OPTIONS[1].label}
              open={menu === 'where'}
              onToggle={() => toggle('where')}
              onDismiss={() => setMenu(null)}
            >
              {CHILD_WHERE_OPTIONS.map((o) => (
                <MenuOption
                  key={o.value}
                  checked={form.childWorktree === (o.value === 'worktree')}
                  onSelect={() => pick({ childWorktree: o.value === 'worktree' })}
                >
                  {o.label}
                </MenuOption>
              ))}
            </DefaultChip>
            <DefaultChip label="Git" value={form.childAllowGit ? 'allow' : 'ask'} open={menu === 'git'} onToggle={() => toggle('git')} onDismiss={() => setMenu(null)}>
              {CHILD_GIT_OPTIONS.map((o) => (
                <MenuOption
                  key={o.value}
                  checked={form.childAllowGit === (o.value === 'allow')}
                  onSelect={() => pick({ childAllowGit: o.value === 'allow' })}
                >
                  {o.label}
                </MenuOption>
              ))}
            </DefaultChip>
            <DefaultChip label="Base" value={form.childBaseRef.trim() || 'project default'} open={menu === 'base'} onToggle={() => toggle('base')} onDismiss={() => setMenu(null)}>
              <input
                aria-label="Base ref"
                className="orch-form__menu-input"
                value={form.childBaseRef}
                placeholder="project default"
                autoFocus
                onChange={(e) => update({ childBaseRef: e.target.value }, 'childDefaults')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault();
                    setMenu(null);
                  }
                }}
              />
              <span className="orch-form__menu-note">Each worktree branches from this. Empty = each project's default branch.</span>
            </DefaultChip>
          </div>
          <FieldError message={errors.childDefaults} />
          <span className="orch-form__roster-line">{rosterLine(form.name)}</span>
        </div>

        <div className="orch-form__guards">
          <GuardRow title="Ask before spawning" desc="Shows the plan and the exact francois argv; nothing starts until you approve.">
            <Switch label="Ask before spawning" on={form.askBeforeSpawning} onChange={(on) => update({ askBeforeSpawning: on })} />
          </GuardRow>
          <GuardRow title="Approvals come to you" desc="A child blocked on a tool call goes to Needs you — never auto-answered by the orchestrator.">
            <span title="Always on" className="orch-form__locked">
              <Switch label="Approvals come to you (always on)" on onChange={() => {}} disabled className="orch-form__switch--locked" />
            </span>
          </GuardRow>
          <GuardRow title="Let sessions spawn sessions" desc={nestedSpawnLine(form.name)}>
            <Switch label="Let sessions spawn sessions" on={false} onChange={() => {}} disabled />
          </GuardRow>
        </div>
      </div>

      {errors.form && (
        <div role="alert" className="orch-form__banner">
          {errors.form}
        </div>
      )}

      <div className="orch-form__footer">
        <span className={isWsl || accountId === null ? 'orch-form__footer-note orch-form__footer-note--error' : 'orch-form__footer-note'}>{footerNote}</span>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" shortcut="⌘⏎" onClick={() => void submit()} disabled={!canStart} busy={submitting} title={isWsl ? WSL_REFUSAL : undefined}>
          Start orchestrator
        </Button>
      </div>
    </>
  );
}

function FieldError({ message }: { message?: string }) {
  return message ? <span className="orch-form__error">{message}</span> : null;
}

function Stepper({
  label,
  limit,
  form,
  display,
  onStep,
}: {
  label: string;
  limit: LimitKey;
  form: OrchestratorForm;
  display: string;
  onStep: (key: LimitKey, dir: 1 | -1) => void;
}) {
  return (
    <div className="orch-form__limit" role="group" aria-label={label}>
      <span className="orch-form__limit-label">{label}</span>
      <div className="orch-form__stepper">
        <span className="orch-form__limit-value" aria-live="polite">
          {display}
        </span>
        <button type="button" className="orch-form__step" aria-label={`Decrease ${label.toLowerCase()}`} disabled={!canStepLimit(form, limit, -1)} onClick={() => onStep(limit, -1)}>
          −
        </button>
        <button type="button" className="orch-form__step" aria-label={`Increase ${label.toLowerCase()}`} disabled={!canStepLimit(form, limit, 1)} onClick={() => onStep(limit, 1)}>
          +
        </button>
      </div>
    </div>
  );
}

function GuardRow({ title, desc, children }: { title: string; desc: string; children: ReactNode }) {
  return (
    <div className="orch-form__guard">
      <div className="orch-form__guard-text">
        <span className="orch-form__guard-title">{title}</span>
        <span className="orch-form__guard-desc">{desc}</span>
      </div>
      {children}
    </div>
  );
}
