import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../contract/common';
import type { FleetState } from '../../contract/orchestrator';
import { orchestratorControls, orchestratorCrumb, orchestratorPill, sessionMetaLine } from './session-header';
import { TOPBAR_NEVER_DROPS } from './topbar';

const base = { cwd: '/home/me/code/orbit/api', worktree: undefined } as unknown as SessionMeta;

describe('sessionMetaLine', () => {
  it('reads "<branch>  /  worktree" for a worktree session, with the path in the title', () => {
    const line = sessionMetaLine(base, '/home/me', 'feat/auth-retry');
    expect(line).toEqual({ branch: 'feat/auth-retry', text: 'feat/auth-retry  /  worktree', title: '~/code/orbit/api' });
  });

  it('a cohorte host reads its feature: <branch> / cohorte · <stage> (jira-cohorte-bridge FR-9c)', () => {
    const line = sessionMetaLine(base, '/home/me', null, 'feat/orb-412 / cohorte · review round 1');
    expect(line).toEqual({ branch: 'feat/orb-412 / cohorte · review round 1', text: 'feat/orb-412 / cohorte · review round 1', title: '~/code/orbit/api' });
  });

  it('falls back to the abbreviated cwd when there is no worktree (no branch probe runs)', () => {
    const line = sessionMetaLine(base, '/home/me', null);
    expect(line).toEqual({ branch: null, text: '~/code/orbit/api', title: '~/code/orbit/api' });
  });

  it('shows a WSL path in its distro:linux form (displayWslCwd)', () => {
    const wsl = { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo', worktree: undefined } as unknown as SessionMeta;
    const line = sessionMetaLine(wsl, 'C:\\Users\\me', null);
    expect(line.text).toBe('Ubuntu:/home/me/repo');
  });
});

describe('orchestrator header (FR-21 / FR-26)', () => {
  const meters = { active: 0, maxParallel: 4, sessions: 0, maxSessions: 8, tokensUsed: 0, tokensPartial: false, tokenBudget: 3_000_000 };
  const orch = (status: SessionMeta['status'] = 'idle') =>
    ({ id: 'o', name: 'release', status, orchestrator: { scope: ['p1', 'p2', 'gone'] } }) as unknown as SessionMeta;
  const activeStep = { key: 'r:1', requestId: 'r', index: 1, step: {} as never, state: 'active' as const, afterKeys: [] };
  const fleet = (over: Partial<FleetState> = {}): FleetState => ({ orchestratorId: 'o', paused: false, steps: [], meters, ...over });
  const projects = [
    { id: 'p1', name: 'orbit' },
    { id: 'p2', name: 'docs' },
  ];

  it('crumbs the scope project names, an unknown id as itself', () => {
    expect(orchestratorCrumb(orch(), projects)).toBe('orchestrator  /  orbit · docs · gone');
    expect(orchestratorCrumb({ ...orch(), orchestrator: { scope: [] } }, projects)).toBe('orchestrator');
  });

  it('pill: a pending plan is violet and wins over everything', () => {
    const f = fleet({ steps: [activeStep], pending: { requestId: 'q', orchestratorId: 'o', createdAt: 0, steps: [{} as never, {} as never], argv: '' } });
    expect(orchestratorPill(orch('awaiting_approval'), f, [])).toEqual({ tone: 'attention', text: 'Waiting on you · plan of 2', ticks: false });
  });

  it("pill: the orchestrator's own ask or failure falls back to the ordinary chip", () => {
    const f = fleet({ steps: [activeStep] });
    expect(orchestratorPill(orch('awaiting_input'), f, [])).toBeNull();
    expect(orchestratorPill(orch('error'), f, [])).toBeNull();
  });

  it('pill: conducting is cyan and ticks, even with its own turn settled', () => {
    expect(orchestratorPill(orch('idle'), fleet({ steps: [activeStep], meters: { ...meters, sessions: 5 } }), [])).toEqual({
      tone: 'running',
      text: 'Conducting · 5 sessions',
      ticks: true,
    });
  });

  it('pill: quiet, or no fleet yet, is the ordinary chip', () => {
    expect(orchestratorPill(orch('running'), fleet(), [])).toBeNull();
    expect(orchestratorPill(orch('running'), undefined, [])).toBeNull();
  });

  it('controls: Pause fleet / Resume follow `paused`, whatever the turn; Stop all when anything is busy', () => {
    expect(orchestratorControls(false, fleet())).toEqual({ pause: 'Pause fleet', stopAll: false });
    expect(orchestratorControls(false, fleet({ paused: true }))).toEqual({ pause: 'Resume', stopAll: false });
    expect(orchestratorControls(true, fleet())).toEqual({ pause: 'Pause fleet', stopAll: true });
    expect(orchestratorControls(false, fleet({ steps: [activeStep] }))).toEqual({ pause: 'Pause fleet', stopAll: true });
    expect(orchestratorControls(true, undefined)).toEqual({ pause: null, stopAll: true });
  });

  it('never drops the two controls from the ranked topbar (like Stop)', () => {
    expect(TOPBAR_NEVER_DROPS).toContain('pauseFleet');
    expect(TOPBAR_NEVER_DROPS).toContain('stopAll');
  });
});
