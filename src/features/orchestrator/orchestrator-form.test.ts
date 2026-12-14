import { describe, expect, it } from 'vitest';
import type { AppError } from '../../../contract/common';
import {
  CHILD_PERMISSION_OPTIONS,
  DEFAULT_PERMISSION_OPTIONS,
  LIMIT_BOUNDS,
  approvalsGuard,
  bypassWarning,
  TOKEN_BUDGET_LADDER,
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
  validateLimits,
  validateOrchestratorForm,
  type OrchestratorForm,
} from './orchestrator-form';

const valid = (over: Partial<OrchestratorForm> = {}): OrchestratorForm => ({
  ...defaultOrchestratorForm(['p1']),
  goal: 'Ship 0.47',
  name: 'release-0.47',
  ...over,
});

describe('defaultOrchestratorForm', () => {
  it('carries the spec defaults: 4 · 8 · 3M · accept edits · own worktree · Git ask · ask before spawning', () => {
    const f = defaultOrchestratorForm([]);
    expect(f.maxParallel).toBe(4);
    expect(f.maxSessions).toBe(8);
    expect(f.tokenBudget).toBe(3_000_000);
    expect(f.childPermissionMode).toBe('auto');
    expect(f.childWorktree).toBe(true);
    expect(f.childAllowGit).toBe(false);
    expect(f.childModelId).toBe('');
    expect(f.childBaseRef).toBe('');
    expect(f.askBeforeSpawning).toBe(true);
    expect(f.goal).toBe('');
    expect(f.name).toBe('');
    expect(f.modelId).toBe('');
  });

  it('seeds the scope with the given projects, without duplicates', () => {
    expect(defaultOrchestratorForm(['a', 'a', 'b']).scope).toEqual(['a', 'b']);
  });
});

describe('formatTokenBudget', () => {
  it('shows millions as M and thousands as k', () => {
    expect(formatTokenBudget(3_000_000)).toBe('3M');
    expect(formatTokenBudget(50_000_000)).toBe('50M');
    expect(formatTokenBudget(1_500_000)).toBe('1.5M');
    expect(formatTokenBudget(100_000)).toBe('100k');
    expect(formatTokenBudget(250_000)).toBe('250k');
  });
});

describe('the token budget ladder', () => {
  it('starts at exactly 100k, ends at exactly 50M, and is strictly increasing', () => {
    expect(TOKEN_BUDGET_LADDER[0]).toBe(100_000);
    expect(TOKEN_BUDGET_LADDER[TOKEN_BUDGET_LADDER.length - 1]).toBe(50_000_000);
    for (let i = 1; i < TOKEN_BUDGET_LADDER.length; i++) {
      expect(TOKEN_BUDGET_LADDER[i]).toBeGreaterThan(TOKEN_BUDGET_LADDER[i - 1]);
    }
    expect(TOKEN_BUDGET_LADDER).toContain(3_000_000);
  });

  it('steps to the next rung either way and stops at the ends', () => {
    let f = defaultOrchestratorForm([]);
    f = stepLimit(f, 'tokenBudget', 1);
    expect(f.tokenBudget).toBe(TOKEN_BUDGET_LADDER[TOKEN_BUDGET_LADDER.indexOf(3_000_000) + 1]);
    for (let i = 0; i < 40; i++) f = stepLimit(f, 'tokenBudget', 1);
    expect(f.tokenBudget).toBe(50_000_000);
    expect(canStepLimit(f, 'tokenBudget', 1)).toBe(false);
    for (let i = 0; i < 40; i++) f = stepLimit(f, 'tokenBudget', -1);
    expect(f.tokenBudget).toBe(100_000);
    expect(canStepLimit(f, 'tokenBudget', -1)).toBe(false);
  });

  it('snaps an off-ladder value onto the ladder in the stepped direction', () => {
    const f = { ...defaultOrchestratorForm([]), tokenBudget: 2_500_000 };
    expect(stepLimit(f, 'tokenBudget', 1).tokenBudget).toBe(3_000_000);
    expect(stepLimit(f, 'tokenBudget', -1).tokenBudget).toBe(2_000_000);
  });
});

describe('stepLimit — parallel and sessions', () => {
  it('clamps Max in parallel to 1–8', () => {
    let f = defaultOrchestratorForm([]);
    for (let i = 0; i < 20; i++) f = stepLimit(f, 'maxParallel', 1);
    expect(f.maxParallel).toBe(LIMIT_BOUNDS.maxParallel.max);
    for (let i = 0; i < 20; i++) f = stepLimit(f, 'maxParallel', -1);
    expect(f.maxParallel).toBe(1);
    expect(canStepLimit(f, 'maxParallel', -1)).toBe(false);
  });

  it('clamps Max sessions to 1–32', () => {
    let f = { ...defaultOrchestratorForm([]), maxParallel: 1, maxSessions: 1 };
    expect(canStepLimit(f, 'maxSessions', -1)).toBe(false);
    for (let i = 0; i < 50; i++) f = stepLimit(f, 'maxSessions', 1);
    expect(f.maxSessions).toBe(32);
    expect(canStepLimit(f, 'maxSessions', 1)).toBe(false);
  });

  it('raising parallel past sessions carries sessions up with it', () => {
    const f = stepLimit({ ...defaultOrchestratorForm([]), maxParallel: 4, maxSessions: 4 }, 'maxParallel', 1);
    expect(f.maxParallel).toBe(5);
    expect(f.maxSessions).toBe(5);
  });

  it('sessions cannot be stepped below parallel', () => {
    const f = { ...defaultOrchestratorForm([]), maxParallel: 4, maxSessions: 4 };
    expect(canStepLimit(f, 'maxSessions', -1)).toBe(false);
    expect(stepLimit(f, 'maxSessions', -1).maxSessions).toBe(4);
  });

  it('no sequence of steps ever yields sessions < parallel', () => {
    const keys = ['maxParallel', 'maxSessions'] as const;
    let f = defaultOrchestratorForm([]);
    let seed = 7;
    for (let i = 0; i < 500; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const key = keys[seed % 2];
      const dir = (seed >> 3) % 2 === 0 ? 1 : -1;
      f = stepLimit(f, key, dir);
      expect(f.maxSessions).toBeGreaterThanOrEqual(f.maxParallel);
      expect(f.maxParallel).toBeGreaterThanOrEqual(1);
      expect(f.maxParallel).toBeLessThanOrEqual(8);
      expect(f.maxSessions).toBeLessThanOrEqual(32);
    }
  });
});

describe('validateLimits / stepLimit on bare limits (FR-27 mid-run)', () => {
  const limits = { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 };

  it('accepts the defaults and refuses out-of-range or inverted limits', () => {
    expect(validateLimits(limits)).toBeNull();
    expect(validateLimits({ ...limits, maxParallel: 9 })).toMatch(/1–8/);
    expect(validateLimits({ ...limits, tokenBudget: 1 })).toMatch(/100k–50M/);
    expect(validateLimits({ ...limits, maxSessions: 2 })).toBe('Max sessions must be at least max in parallel.');
  });

  it('steps a bare limits object and keeps its shape', () => {
    expect(stepLimit(limits, 'maxParallel', 1)).toEqual({ maxParallel: 5, maxSessions: 8, tokenBudget: 3_000_000 });
    expect(stepLimit(limits, 'tokenBudget', 1)).toEqual({ ...limits, tokenBudget: 5_000_000 });
    expect(canStepLimit({ ...limits, maxSessions: 4 }, 'maxSessions', -1)).toBe(false);
  });
});

describe('validateOrchestratorForm', () => {
  it('accepts a valid form', () => {
    expect(validateOrchestratorForm(valid(), { runtime: 'native' })).toEqual({});
  });

  it('requires a goal', () => {
    expect(validateOrchestratorForm(valid({ goal: '   ' }), { runtime: 'native' }).goal).toBeTruthy();
  });

  it('measures the 32 KiB goal limit in UTF-8 bytes, not characters', () => {
    const fits = 'a'.repeat(32 * 1024);
    expect(validateOrchestratorForm(valid({ goal: fits }), { runtime: 'native' }).goal).toBeUndefined();
    // 11 000 three-byte characters = 33 000 bytes, under 32 768 characters.
    const tooBig = '€'.repeat(11_000);
    expect(tooBig.length).toBeLessThan(32 * 1024);
    expect(validateOrchestratorForm(valid({ goal: tooBig }), { runtime: 'native' }).goal).toBeTruthy();
  });

  it('requires a name', () => {
    expect(validateOrchestratorForm(valid({ name: ' ' }), { runtime: 'native' }).name).toBeTruthy();
  });

  it('requires 1–16 scope projects', () => {
    expect(validateOrchestratorForm(valid({ scope: [] }), { runtime: 'native' }).scope).toBeTruthy();
    const many = Array.from({ length: 17 }, (_, i) => `p${i}`);
    expect(validateOrchestratorForm(valid({ scope: many }), { runtime: 'native' }).scope).toBeTruthy();
    const sixteen = many.slice(0, 16);
    expect(validateOrchestratorForm(valid({ scope: sixteen }), { runtime: 'native' }).scope).toBeUndefined();
  });

  it('flags limits out of range or sessions below parallel', () => {
    expect(validateOrchestratorForm(valid({ maxParallel: 9, maxSessions: 9 }), { runtime: 'native' }).limits).toBeTruthy();
    expect(validateOrchestratorForm(valid({ maxParallel: 4, maxSessions: 3 }), { runtime: 'native' }).limits).toBeTruthy();
    expect(validateOrchestratorForm(valid({ tokenBudget: 99_999 }), { runtime: 'native' }).limits).toBeTruthy();
    expect(validateOrchestratorForm(valid({ tokenBudget: 50_000_001 }), { runtime: 'native' }).limits).toBeTruthy();
  });

  it('refuses WSL with the spec copy', () => {
    expect(validateOrchestratorForm(valid(), { runtime: 'wsl' }).form).toBe('An orchestrator cannot run under WSL yet');
  });
});

describe('toCreateInput', () => {
  it('maps the defaults to exactly the contract keys, omitting the project-default child fields', () => {
    const input = toCreateInput(valid({ modelId: 'claude-opus-5' }), { accountId: 'default', runtime: 'native' });
    expect(input).toStrictEqual({
      name: 'release-0.47',
      session: { modelId: 'claude-opus-5', accountId: 'default' },
      config: {
        goal: 'Ship 0.47',
        scope: ['p1'],
        limits: { maxParallel: 4, maxSessions: 8, tokenBudget: 3_000_000 },
        childDefaults: { permissionMode: 'auto', worktree: true, allowGit: false },
        askBeforeSpawning: true,
      },
    });
    expect('modelId' in input.config.childDefaults).toBe(false);
    expect('baseRef' in input.config.childDefaults).toBe(false);
    expect('runtime' in input.session).toBe(false);
  });

  it('stores neither the locked approvals switch nor nested spawning', () => {
    const input = toCreateInput(valid(), { accountId: 'default', runtime: 'native' });
    expect(Object.keys(input.config).sort()).toEqual(['askBeforeSpawning', 'childDefaults', 'goal', 'limits', 'scope']);
  });

  it('trims the name and goal and passes explicit child overrides through', () => {
    const input = toCreateInput(
      valid({
        name: '  conductor ',
        goal: '  do it \n',
        childModelId: 'claude-sonnet-5',
        childBaseRef: ' develop ',
        childPermissionMode: 'plan',
        childWorktree: false,
        childAllowGit: true,
        askBeforeSpawning: false,
      }),
      { accountId: 'work', runtime: 'native' },
    );
    expect(input.name).toBe('conductor');
    expect(input.config.goal).toBe('do it');
    expect(input.config.childDefaults).toStrictEqual({
      modelId: 'claude-sonnet-5',
      permissionMode: 'plan',
      worktree: false,
      allowGit: true,
      baseRef: 'develop',
    });
    expect(input.config.askBeforeSpawning).toBe(false);
    expect(input.session).toStrictEqual({ accountId: 'work' });
  });

  it('sends a non-native runtime so the core can refuse it', () => {
    expect(toCreateInput(valid(), { accountId: 'default', runtime: 'wsl' }).session.runtime).toBe('wsl');
  });

  it('never sends cwd, permissionMode, profile or systemPrompt in session', () => {
    const s = toCreateInput(valid({ modelId: 'm' }), { accountId: 'default', runtime: 'wsl' }).session;
    for (const k of Object.keys(s)) expect(['modelId', 'accountId', 'effort', 'runtime']).toContain(k);
  });
});

describe('errorFieldOf', () => {
  const e = (code: AppError['code'], field?: unknown): AppError => ({
    code,
    message: 'm',
    ...(field === undefined ? {} : { detail: { field } }),
  });

  it('maps the core field paths onto form slots', () => {
    expect(errorFieldOf(e('INVALID_INPUT', 'name'))).toBe('name');
    expect(errorFieldOf(e('INVALID_INPUT', 'config.goal'))).toBe('goal');
    expect(errorFieldOf(e('INVALID_INPUT', 'config.scope'))).toBe('scope');
    expect(errorFieldOf(e('INVALID_INPUT', 'config.limits.maxParallel'))).toBe('limits');
    expect(errorFieldOf(e('INVALID_INPUT', 'config.limits.tokenBudget'))).toBe('limits');
    expect(errorFieldOf(e('INVALID_INPUT', 'config.childDefaults.permissionMode'))).toBe('childDefaults');
    expect(errorFieldOf(e('INVALID_INPUT', 'session.modelId'))).toBe('model');
    expect(errorFieldOf(e('INVALID_INPUT', 'session.accountId'))).toBe('model');
  });

  it('keys on detail.field whatever the code — an unknown scope project is PROJECT_NOT_FOUND', () => {
    expect(errorFieldOf(e('PROJECT_NOT_FOUND', 'config.scope'))).toBe('scope');
  });

  it('sends anything else to the banner above the footer', () => {
    expect(errorFieldOf(e('INVALID_INPUT', 'session.runtime'))).toBeNull();
    expect(errorFieldOf(e('INVALID_INPUT', 'something.else'))).toBeNull();
    expect(errorFieldOf(e('INVALID_INPUT'))).toBeNull();
    expect(errorFieldOf(e('INTERNAL'))).toBeNull();
    expect(errorFieldOf({ code: 'INVALID_INPUT', message: 'm', detail: { field: 3 } })).toBeNull();
  });
});

describe('orchestratorAccountId', () => {
  const claude = (id: string) => ({ id, kind: 'claude-code-oauth' as const });
  const codex = (id: string) => ({ id, kind: 'codex-cli' as const });

  it('keeps the preferred account when it speaks Claude Code', () => {
    expect(orchestratorAccountId([claude('default'), claude('work')], 'work')).toBe('work');
  });

  it('falls back to the default Claude Code account, then the first one', () => {
    expect(orchestratorAccountId([codex('cx'), claude('default'), claude('work')], 'cx')).toBe('default');
    expect(orchestratorAccountId([codex('cx'), claude('work')], 'cx')).toBe('work');
  });

  it('is null with no Claude Code account', () => {
    expect(orchestratorAccountId([codex('cx')], 'cx')).toBeNull();
    expect(orchestratorAccountId([], 'default')).toBeNull();
  });
});

describe('scopeAddable', () => {
  it('lists the projects not yet in scope whose root exists', () => {
    const projects = [
      { id: 'a', name: 'orbit', rootExists: true },
      { id: 'b', name: 'docs', rootExists: true },
      { id: 'c', name: 'gone', rootExists: false },
    ];
    expect(scopeAddable(projects, ['a']).map((p) => p.id)).toEqual(['b']);
  });
});

describe('copy', () => {
  it('names the orchestrator in the roster and nesting lines, with a fallback when unnamed', () => {
    expect(rosterLine('release-0.47')).toBe('Each spawned session shows up in your roster under release-0.47, like any other.');
    expect(nestedSpawnLine('release-0.47')).toBe('Not yet: only release-0.47 can spawn. Keeps the tree one level deep.');
    expect(rosterLine('  ')).toBe('Each spawned session shows up in your roster under this orchestrator, like any other.');
    expect(nestedSpawnLine('')).toBe('Not yet: only this orchestrator can spawn. Keeps the tree one level deep.');
  });
});

describe('child permission modes (bypass amendment, Figma 64)', () => {
  it('the modal offers bypass last, flagged as the one danger option', () => {
    expect(DEFAULT_PERMISSION_OPTIONS.map((o) => o.value)).toEqual(['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']);
    expect(DEFAULT_PERMISSION_OPTIONS.filter((o) => o.danger).map((o) => o.value)).toEqual(['bypassPermissions']);
  });

  it('a plan step menu still never offers bypass', () => {
    expect(CHILD_PERMISSION_OPTIONS.map((o) => o.value)).not.toContain('bypassPermissions');
  });

  it('bypass reaches the wire unchanged', () => {
    expect(toCreateInput(valid({ childPermissionMode: 'bypassPermissions' }), { accountId: 'default', runtime: 'native' }).config.childDefaults.permissionMode).toBe(
      'bypassPermissions',
    );
  });

  it('only bypass shows the warning and turns the approvals guard moot', () => {
    expect(bypassWarning('acceptEdits')).toBeNull();
    expect(bypassWarning('auto')).toBeNull();
    expect(approvalsGuard('auto').moot).toBe(false);
    expect(bypassWarning('bypassPermissions')).toMatch(/without asking/);
    expect(approvalsGuard('acceptEdits').moot).toBe(false);
    const b = approvalsGuard('bypassPermissions');
    expect(b.moot).toBe(true);
    expect(b.desc).toMatch(/never stop to ask/);
  });
});
