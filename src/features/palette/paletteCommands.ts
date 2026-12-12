import { modelCatalogStep } from './model-catalog';
// Registration of the seven built-in palette commands (FR-6) plus agents-panel's
// eighth "New agent" (FR-7). In this single-App architecture the per-feature
// bootstraps are centralized here and called once at app mount; each command still
// delegates to its owning feature's own action/channel exactly as the spec pins.

import type { PaletteCommand } from '../../../contract/command-palette';
import type { Result, RuntimeCapability } from '../../../contract/common';
import type { PanelTab } from '../../app/appShell';
import { agentsKill, sessionClearAttachments, sessionCompact, skillsRun } from '../../lib/api';
import { canOpenShellPane, paneCount, shellPaneEligibleProjects } from '../../lib/layoutStore';
import { useNotificationsStore } from '../../lib/notificationsStore';
import { pendingOrchestratorIds, sessionNeedsYou } from '../../lib/orchestrator-attention';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { permissionRulesCapability, sessionCapability, sessionIsRetired } from '../../lib/runtimeCapability';
import { filterSessionsInProject } from '../../lib/session-scope';
import { resolveDensity, useDensityStore } from '../../lib/densityStore';
import { useStore } from '../../lib/store';
import { listScope, useJiraStore } from '../../lib/jiraStore';
import { pickUpCountLabel, rosterTicketMode } from '../jira/ticket-roster';
import { requestTicketTask } from '../jira/ticket-task-request';
import { focusedSessionId } from '../../lib/layoutStore';
import { clearReport, resolveClearProjectId } from '../conversation/attachments';
import { useBlameStore } from '../code/blame';
import { useCodeStore } from '../code/codeStore';
import { rootKey } from '../code/editor-root';
import { lspLanguageForPath } from '../code/lsp-status';
import { lspKey, useLspStore } from '../code/lspStore';
import { createPrAvailability, requestCreatePr } from '../diff/create-pr';
import { requestWorktreePreset } from '../sessions/worktree';
import { activeRepositoryInfo, repositoryInfoForCwd } from '../../lib/hooks/useRepositoryInfo';
import { repositoryLabels } from '../../lib/repository-provider';
import { closeDisplayedShell, cycleShell, newShell, requestActiveShellRename } from '../shell/shellActions';
import { skillRowKey } from '../skills/skills-loaded';
import { buildSkillsRunRequest } from '../skills/skills-run';
import { checkUpdateManually } from '../update/update';
import { requestUsageRefresh } from '../usage/usage';
import { registerPaletteCommand as registerCommand, requestBodyFocusOnClose, showToast } from './palette';
import { getPaletteDiffCount, getPaletteRunningAgents, getPaletteSkills } from './paletteData';

const commandCapabilities: Record<string, RuntimeCapability> = {
  'switch-model': 'modelSwitching', 'compact-context': 'compaction',
  'run-skill': 'skills', 'attach-mcp-server': 'mcp',
  'new-agent': 'subagents', 'kill-agent': 'subagents', 'manage-permissions': 'permissions',
};

function registerPaletteCommand(command: PaletteCommand): void {
  const capability = commandCapabilities[command.id];
  if (!capability) {
    registerCommand(command);
    return;
  }
  const state = (sessionId: string | null) => {
    if (!sessionId) return { available: false, reason: 'Select a session first.' };
    const meta = useStore.getState().sessions.find(s => s.id === sessionId);
    return meta ? (command.id === 'manage-permissions' ? permissionRulesCapability(meta) : sessionCapability(meta, capability)) : { available: false, reason: 'Session is not available.' };
  };
  const allowed = (sessionId: string | null) => {
    const cap = state(sessionId);
    if (!cap.available) showToast(cap.reason ?? 'Action unavailable.', 'error');
    return cap.available;
  };
  registerCommand({
    ...command,
    enabled: ctx => state(ctx.activeSessionId).available && (command.enabled?.(ctx) ?? true),
    hint: () => {
      const cap = state(useStore.getState().activeSessionId);
      return cap.available ? (command.hint?.() ?? '') : (cap.reason ?? 'Action unavailable.');
    },
    run: ctx => {
      const sessionId = ctx.activeSessionId;
      if (!allowed(sessionId)) return;
      const step = command.run(ctx);
      if (!step) return;
      return {
        ...step,
        onPick: id => {
          if (allowed(sessionId)) step.onPick(id);
        },
      };
    },
  });
}

const formatTokens = (t: number): string => (t >= 1000 ? (t / 1000).toFixed(1) + 'K' : String(t));

// design 7a: the right column is gone — Agents/MCP/Skills/Workflows are main-pane
// tabs opened from the roster's quiet rows. The palette opens the same tabs, with
// the toggle grammar every other view command here uses (a second run returns to
// SESSION) so the row never becomes a one-way door.
function openPanelTabCommand(pane: PanelTab): () => void {
  return () => {
    const st = useStore.getState();
    st.setFocusedPane('main');
    st.setMainTab(st.mainTab === pane ? 'session' : pane);
    requestBodyFocusOnClose(); // FR-16 exception: don't restore into a now-hidden pane
  };
}

/** Fire-and-forget a delegated IPC call, toasting on ok:false or rejection (FR-18). */
function delegate(p: Promise<Result<unknown>>): void {
  p.then((res) => {
    if (!res.ok) showToast(res.error.message, 'error');
  }).catch(() => showToast('Command failed unexpectedly', 'error'));
}

/**
 * session-attachments FR-18: which project "Clear project attachments" sweeps —
 * the selected one, else the active session's. ClearScope has no "everything"
 * member, so a null disables the command.
 */
function clearAttachmentsProjectId(activeSessionId: string | null): string | null {
  const st = useStore.getState();
  return resolveClearProjectId(st.activeProjectId, activeSessionId, st.sessions);
}

/**
 * unbound-panes FR-9: the projects a shell pane can be rooted at — registered,
 * with a root that still exists (`PROJECT_ROOT_MISSING` is refused before any
 * PTY is spawned, so offering a dead root would only ever produce an error
 * pane), and under the per-owner shell cap (edge case 4) — a project already
 * showing `SHELL_LIMIT_REACHED` stays off the palette until one of its shell
 * panes closes.
 */
function shellPaneProjects() {
  const st = useStore.getState();
  return shellPaneEligibleProjects(st.projects, st.extraPanes);
}

let registered = false;

/** Idempotent — call once at app bootstrap. */
export function registerBuiltinCommands(): void {
  if (registered) return;
  registered = true;

  // 1 — New session (sessions-sidebar)
  registerPaletteCommand({
    id: 'new-session',
    glyph: '＋',
    // redesign "Graphite & Signal" (Figma 136:5239): the flow is called a task now,
    // and the hint names the project it will land in.
    name: 'New task',
    hint: () => {
      const st = useStore.getState();
      return st.projects.find((p) => p.id === st.activeProjectId)?.name ?? 'spin up in cwd';
    },
    run: () => {
      useStore.getState().setNewSessionOpen(true);
    },
  });

  // 1a — Adopt cloud session (cloud-sessions FR-14): the second way into the
  // adopt modal, beside pane [1]'s own action. Needs NO session — adoption
  // brings one INTO the fleet, so it is reachable from an empty app.
  registerPaletteCommand({
    id: 'adopt-cloud-session',
    glyph: '☁',
    name: 'Adopt cloud session',
    hint: () => 'paste a claude.ai/code link',
    run: () => {
      useStore.getState().setAdoptCloudOpen(true);
    },
  });

  // 1j — Pick up a ticket (jira-tickets FR-25, JI-6): New task on *From a ticket* — offered only
  // once Jira is set up, like the roster footer it mirrors.
  registerPaletteCommand({
    id: 'jira-pick-up-ticket',
    glyph: '＋',
    name: 'Pick up a ticket',
    hint: () => pickUpCountLabel(useJiraStore.getState().lastListCounts[listScope(useStore.getState().activeProjectId)]) ?? 'Jira',
    enabled: () => rosterTicketMode(useJiraStore.getState()),
    run: () => requestTicketTask(),
  });

  // 1b — Session settings… (session-settings-sheet FR-19): opens the same sheet
  // the run chip and the sidebar row's context menu open, in EDIT mode, for the
  // ACTIVE session. Not a SecondaryStep — it acts on one session, so it just
  // opens the sheet and closes the palette. Supersedes session-rename's
  // dedicated "Rename session" entry — renaming is now the sheet's NAME row.
  registerPaletteCommand({
    id: 'session-settings',
    glyph: '⚙',
    name: 'Session settings…',
    // design brief §3: this row carries no right-aligned hint.
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (ctx.activeSessionId) useStore.getState().setSessionSettingsId(ctx.activeSessionId);
    },
  });

  // 2 — Switch model (session-engine)
  registerPaletteCommand({
    id: 'switch-model',
    glyph: '⇄',
    name: 'Switch model',
    // Figma 136:5253: what is running now — `Opus 5 · low`.
    hint: () => {
      const st = useStore.getState();
      const s = st.sessions.find((x) => x.id === focusedSessionId(st));
      return s ? [s.model.label, s.effort].filter(Boolean).join(' · ') : '';
    },
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => ctx.activeSessionId ? modelCatalogStep(ctx.activeSessionId) : undefined,
  });

  // 3 — Attach MCP server (mcp-panel)
  registerPaletteCommand({
    id: 'attach-mcp-server',
    glyph: '⊞',
    name: 'Attach MCP server',
    hint: () => 'from registry',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab('mcp'); // the attach overlay lives inside McpPanel — open its tab first
      st.setMcpAttachOpen(true);
    },
  });

  // 4 — Run skill (skills-panel)
  registerPaletteCommand({
    id: 'run-skill',
    glyph: '✦',
    name: 'Run a skill',
    hint: () => {
      const n = getPaletteSkills(focusedSessionId(useStore.getState())).length;
      return n > 0 ? `${n} installed` : 'browse installed';
    },
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      const sid = ctx.activeSessionId;
      // pr-142 §6: id keyed on skillRowKey (invocation when present), same
      // fix as SkillsListBody's B1 — a repo's '/skill:deploy' and the user's
      // '/deploy' both derive to the bare name 'deploy' and must not collide.
      const skills = getPaletteSkills(sid);
      return {
        placeholder: 'browse installed skills',
        items: skills.map((s) => ({ id: skillRowKey(s), label: s.name, hint: s.description })),
        onPick: (id) => {
          if (!sid) return;
          const skill = skills.find((s) => skillRowKey(s) === id);
          if (!skill) return;
          // pi-skills-capabilities §5: this must agree with the Skills panel's
          // own Run — a fresh clientMessageId + the session's idle/busy delivery,
          // ignored by every runtime but Pi (skills-run.ts's piSkillDelivery) —
          // and, per pr-142 §6, the picked entry's own `invocation`.
          delegate(
            skillsRun(
              buildSkillsRunRequest(sid, skill, undefined),
            ) as Promise<Result<unknown>>,
          );
        },
      };
    },
  });

  // 5 — View diff (app-shell) — reuses app-shell's own d/toggleDiff transition (FR-23)
  registerPaletteCommand({
    id: 'view-diff',
    glyph: '≡',
    name: 'Review changes',
    hint: () => {
      const n = getPaletteDiffCount();
      return `${n} file${n === 1 ? '' : 's'}`;
    },
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab(st.mainTab === 'diff' ? 'session' : 'diff');
      requestBodyFocusOnClose(); // FR-16 exception: don't restore into a now-hidden pane
    },
  });

  // 5b — Overview (overview) — same toggle grammar as View diff, and the same
  // transition app-shell's own `o` key performs.
  registerPaletteCommand({
    id: 'view-overview',
    glyph: '▦',
    name: 'Overview',
    hint: () => {
      const st = useStore.getState();
      const scoped = filterSessionsInProject(st.sessions, st.activeProjectId);
      // Figma 136:5274: the reason to go there, when there is one.
      // orchestrator FR-21: a pending plan is a session that needs you.
      const pendingPlans = pendingOrchestratorIds(st.sessions, useOrchestratorStore.getState().fleets);
      const waiting = scoped.filter((s) => sessionNeedsYou(s, pendingPlans)).length;
      if (waiting > 0) return `${waiting} session${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} you`;
      const n = scoped.length;
      return `${n} session${n === 1 ? '' : 's'} across projects`;
    },
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab(st.mainTab === 'overview' ? 'session' : 'overview');
      requestBodyFocusOnClose(); // FR-16 exception: don't restore into a now-hidden pane
    },
  });

  // 5c — GitHub (github-page FR-1) — same toggle grammar as Overview: the app
  // bar's third app-scoped destination.
  registerPaletteCommand({
    id: 'open-github',
    glyph: '⌬',
    get name() {
      const repo = activeRepositoryInfo();
      return `Open ${repositoryLabels(repo ? repo.provider : 'unknown').name}`;
    },
    hint: () => {
      const repo = activeRepositoryInfo();
      return `${repositoryLabels(repo ? repo.provider : 'unknown').requests.toLowerCase()}, commits, branches`;
    },
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab(st.mainTab === 'github' ? 'session' : 'github');
      requestBodyFocusOnClose(); // FR-16 exception: don't restore into a now-hidden pane
    },
  });

  // 5d — Code (code-editor FR-1): the fourth app-bar destination. No single-key
  // shortcut — Code has none (FR-1), so the palette and the app bar are the doors.
  registerPaletteCommand({
    id: 'open-code',
    glyph: '‹›',
    name: 'Open Code tab',
    hint: () => 'explorer + editor',
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab(st.mainTab === 'code' ? 'session' : 'code');
      requestBodyFocusOnClose(); // FR-16 exception: don't restore into a now-hidden pane
    },
  });
  registerPaletteCommand({
    id: 'go-to-file',
    glyph: '⌕',
    name: 'Go to file…',
    hint: () => '⌘P',
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab('code');
      useCodeStore.getState().setGoToFileOpen(true);
      requestBodyFocusOnClose();
    },
  });
  // code-editor-workspace FR-7: inline blame after the caret line (default on, persisted).
  registerPaletteCommand({
    id: 'code-toggle-inline-blame',
    glyph: '⎇',
    name: 'Code: Toggle inline blame',
    hint: () => (useBlameStore.getState().enabled ? 'on' : 'off'),
    run: () => useBlameStore.getState().toggle(),
  });
  // code-editor-lsp FR-15: trust for the shown root, and a restart of the active file's server.
  const codeRoot = () => useCodeStore.getState().root;
  const activeServer = () => {
    const root = codeRoot();
    const active = root ? useCodeStore.getState().tabsByRootKey[rootKey(root)]?.active : null;
    const language = active ? lspLanguageForPath(active) : null;
    if (!root || !language) return null;
    const status = useLspStore.getState().statusByKey[lspKey(rootKey(root), language)];
    return status && status.state !== 'untrusted' && status.state !== 'missing' ? { root, language, status } : null;
  };
  const trustCommand = (id: string, glyph: string, name: string, trusted: boolean) =>
    registerPaletteCommand({
      id,
      glyph,
      name,
      hint: () => {
        const root = codeRoot();
        return root ? (useCodeStore.getState().filesByRootKey[rootKey(root)]?.data?.rootLabel ?? '') : 'open the Code tab first';
      },
      enabled: () => codeRoot() !== null,
      run: () => {
        const root = codeRoot();
        if (!root) return;
        void useLspStore
          .getState()
          .trust(root, trusted)
          .then((ok) => {
            if (!ok) showToast('Could not change language-server trust for this root.', 'error');
          });
      },
    });
  trustCommand('code-lsp-allow', '✓', 'Code: Allow language servers for this root', true);
  trustCommand('code-lsp-revoke', '⊘', 'Code: Revoke language servers for this root', false);
  registerPaletteCommand({
    id: 'code-lsp-restart',
    glyph: '↻',
    name: 'Code: Restart language server',
    hint: () => activeServer()?.status.server ?? '',
    enabled: () => activeServer() !== null,
    run: () => {
      const s = activeServer();
      if (s) void useLspStore.getState().restart(s.root, s.language);
    },
  });

  // 6 — Compact context (session-engine)
  registerPaletteCommand({
    id: 'compact-context',
    glyph: '⊙',
    name: 'Compact context',
    hint: () => {
      const st = useStore.getState();
      const s = st.sessions.find((x) => x.id === st.activeSessionId);
      return s ? `${formatTokens(s.contextUsedTokens)} → summary` : '→ summary';
    },
    // pi-turn-controls FR-8: a Pi session only accepts compaction while idle
    // (the core would refuse it with SESSION_BUSY anyway) — every other
    // runtime's existing behaviour is untouched.
    enabled: (ctx) => {
      if (ctx.activeSessionId === null) return false;
      const s = useStore.getState().sessions.find((x) => x.id === ctx.activeSessionId);
      return !sessionIsRetired(s);
    },
    run: (ctx) => {
      const sid = ctx.activeSessionId;
      if (sid) delegate(sessionCompact(sid) as Promise<Result<unknown>>);
    },
  });

  // Create PR (Changes panel footer's twin) — hands the job to the agent as a turn.
  registerPaletteCommand({
    id: 'create-pull-request',
    glyph: '⎇',
    get name() {
      const session = useStore.getState().sessions.find(meta => meta.id === useStore.getState().activeSessionId);
      const repo = session ? repositoryInfoForCwd(session.cwd) : null;
      return repo ? `Create ${repositoryLabels(repo.provider).request.toLowerCase()}` : 'Create request';
    },
    hint: () => {
      const st = useStore.getState();
      const cap = createPrAvailability(st.sessions.find((x) => x.id === st.activeSessionId));
      const session = st.sessions.find(meta => meta.id === st.activeSessionId);
      const repo = session ? repositoryInfoForCwd(session.cwd) : null;
      return cap.reason ?? `agent commits, pushes, opens the ${repo ? repositoryLabels(repo.provider).shortRequest : 'request'}`;
    },
    enabled: (ctx) => createPrAvailability(useStore.getState().sessions.find((x) => x.id === ctx.activeSessionId)).available,
    run: (ctx) => {
      const sid = ctx.activeSessionId;
      if (!sid) return;
      void requestCreatePr(sid).then((ok) => {
        if (!ok) showToast('Could not create a request. Check the repository remote and CLI authentication.', 'error');
      });
    },
  });

  // 7 — Kill agent (agents-panel)
  registerPaletteCommand({
    id: 'kill-agent',
    glyph: '⊗',
    name: 'Kill agent',
    hint: () => 'select running',
    enabled: (ctx) => ctx.runningAgentCount > 0,
    run: (ctx) => ({
      placeholder: 'select running agent',
      items: getPaletteRunningAgents(ctx.activeSessionId).map((a) => ({ id: a.id, label: a.name, hint: a.task })),
      onPick: (agentId) => delegate(agentsKill(agentId) as Promise<Result<unknown>>),
    }),
  });

  // 8 — New agent (agents-panel, FR-7) — opens agents-panel's new-agent modal
  registerPaletteCommand({
    id: 'new-agent',
    glyph: '⇉',
    name: 'New agent',
    hint: () => 'describe a task',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: () => {
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab('agents'); // the new-agent modal lives inside AgentsPanel
      st.setNewAgentOpen(true);
    },
  });

  // 9/10 — layout toggles (app-shell): hide/show the sessions + side-panel columns
  registerPaletteCommand({
    id: 'toggle-sessions-column',
    glyph: '◧',
    name: 'Toggle sessions column',
    hint: () => (useStore.getState().showLeftPane ? 'hide left · [' : 'show left · ['),
    run: () => {
      useStore.getState().toggleLeftPane();
    },
  });

  // 10b/c/d/e — design 7a: one command per dissolved right-column pane, opening
  // it as a main tab. The hint names the same hotkey the roster row does.
  registerPaletteCommand({
    id: 'open-agents-panel',
    glyph: '⇉',
    name: 'Agents',
    hint: () => (useStore.getState().mainTab === 'agents' ? 'back to session · 3' : 'open panel · 3'),
    run: openPanelTabCommand('agents'),
  });
  registerPaletteCommand({
    id: 'open-mcp-panel',
    glyph: '⌗',
    name: 'MCP servers',
    hint: () => (useStore.getState().mainTab === 'mcp' ? 'back to session · 4' : 'open panel · 4'),
    run: openPanelTabCommand('mcp'),
  });
  registerPaletteCommand({
    id: 'open-skills-panel',
    glyph: '✦',
    name: 'Skills',
    hint: () => (useStore.getState().mainTab === 'skills' ? 'back to session · 5' : 'open panel · 5'),
    run: openPanelTabCommand('skills'),
  });
  registerPaletteCommand({
    id: 'open-workflows-panel',
    glyph: '▤',
    name: 'Workflows',
    hint: () => (useStore.getState().mainTab === 'workflows' ? 'back to session · 6' : 'open panel · 6'),
    run: openPanelTabCommand('workflows'),
  });

  // 11 — Refresh usage limits (usage-bar FR-28): the mouse-free route to the same
  // channel the bar's click uses. Fire-and-forget — the result arrives as an event.
  registerPaletteCommand({
    id: 'refresh-usage',
    glyph: '↻',
    name: 'Refresh usage limits',
    hint: () => 'plan meters',
    run: () => {
      requestUsageRefresh();
    },
  });

  // 12 — Manage permissions (permission-guardrails FR-26): the only place the
  // rules written by "always allow/deny" are visible, since Claude enforces them
  // upstream and those calls never reach a card again.
  registerPaletteCommand({
    id: 'manage-permissions',
    glyph: '⚿',
    name: 'Manage permissions',
    hint: () => 'view & edit rules',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: () => {
      useStore.getState().setPermissionsOpen(true);
    },
  });

  // 13 — Manage projects (projects FR-31): the other entry point to the modal,
  // alongside the pane [1] switcher's own "Manage projects…" row. Needs NO
  // session — a project is configured whether or not anything is running.
  registerPaletteCommand({
    id: 'manage-projects',
    glyph: '⊟',
    name: 'Manage projects',
    hint: () => 'defaults & standards',
    run: () => {
      useStore.getState().setProjectsOpen(true);
    },
  });

  // 13i — Profiles (session-profiles FR-24): the ⌘K route to the Profiles
  // modal, alongside its sibling entry inside the Projects modal. Needs NO
  // session — a profile is authored whether or not anything is running.
  registerPaletteCommand({
    id: 'manage-profiles',
    glyph: '◆',
    name: 'Profiles…',
    hint: () => {
      const n = useStore.getState().profiles.length;
      return `${n} profile${n === 1 ? '' : 's'}`;
    },
    run: () => {
      useStore.getState().setProfilesOpen(true);
    },
  });

  // 13j — New session with profile… (session-profiles FR-24, story 4): pick a
  // profile, then open New Session pre-selected on it — the one-shot
  // pendingNewSessionProfileId slot NewSessionModal consumes on mount.
  registerPaletteCommand({
    id: 'new-session-with-profile',
    glyph: '＋',
    name: 'New session with profile…',
    hint: () => 'pick a profile',
    enabled: () => useStore.getState().profiles.some((p) => p.kind === 'legacy'),
    run: () => ({
      placeholder: 'pick a profile',
      items: useStore.getState().profiles.filter((p) => p.kind === 'legacy').map((p) => ({ id: p.id, label: p.name })),
      onPick: (profileId) => {
        const st = useStore.getState();
        if (!st.profiles.some((p) => p.id === profileId && p.kind === 'legacy')) return;
        st.setPendingNewSessionProfileId(profileId);
        st.setNewSessionOpen(true);
      },
    }),
  });

  // 13c/13d — Accounts (multi-account FR-33): the mouse-free route to the same
  // modal the status-bar chip opens, plus a direct "Add account" that lands
  // straight in the login view via the one-shot accountsAutoAdd flag. Neither
  // needs a session — an account is registered whether or not anything runs.
  registerPaletteCommand({
    id: 'manage-accounts',
    glyph: '◈',
    name: 'Accounts',
    hint: () => {
      const n = useStore.getState().accounts.length;
      return `${n} account${n === 1 ? '' : 's'}`;
    },
    run: () => {
      useStore.getState().setAccountsOpen(true);
    },
  });
  registerPaletteCommand({
    id: 'add-account',
    glyph: '＋',
    name: 'Add account',
    hint: () => 'sign in to Claude Code',
    run: () => {
      const st = useStore.getState();
      st.setAccountsAutoAdd(true);
      st.setAccountsOpen(true);
    },
  });

  // 13h — Extensions (extensions FR-56): the ⌘K route to the toggle modal, the
  // twin of the titlebar entry. Needs NO session — every registry entry is
  // listed either way, undetected ones included.
  registerPaletteCommand({
    id: 'manage-extensions',
    glyph: '▤',
    name: 'Extensions',
    hint: () => {
      const list = useStore.getState().extensions;
      const on = list.filter((e) => e.enabled && e.detected).length;
      return `${on} available here`;
    },
    run: () => {
      useStore.getState().setExtensionsOpen(true);
    },
  });

  // 13b — New session in worktree (session-worktree FR-16): opens the same modal
  // pre-checked. Listed unconditionally — a non-repo cwd simply hides the
  // checkbox once picked (FR-1).
  registerPaletteCommand({
    id: 'new-session-worktree',
    glyph: '⎇',
    name: 'New session in worktree…',
    hint: () => 'isolated git worktree',
    run: () => {
      requestWorktreePreset();
      useStore.getState().setNewSessionOpen(true);
    },
  });

  // 13c — Clear project attachments (session-attachments FR-18): sweeps the
  // attachments dir of every session registered under the project — driven by the
  // session registry, so worktree sessions are included. Destructive, so it goes
  // through a confirmation step before anything is deleted.
  registerPaletteCommand({
    id: 'clear-project-attachments',
    glyph: '⌫',
    name: 'Clear project attachments',
    hint: () => 'delete attached files',
    enabled: (ctx) => clearAttachmentsProjectId(ctx.activeSessionId) !== null,
    run: (ctx) => {
      const projectId = clearAttachmentsProjectId(ctx.activeSessionId);
      return {
        placeholder: 'delete every attached file in this project?',
        items: [
          { id: 'confirm', label: 'Clear attachments', hint: 'deletes the files on disk' },
          { id: 'cancel', label: 'Cancel', hint: 'keep them' },
        ],
        onPick: (id) => {
          if (id !== 'confirm' || !projectId) return;
          sessionClearAttachments({ kind: 'project', projectId })
            .then((res) => {
              if (!res.ok) showToast(res.error.message, 'error');
              else showToast(clearReport(res.data), res.data.failed > 0 ? 'error' : 'info');
            })
            .catch(() => showToast('Command failed unexpectedly', 'error'));
        },
      };
    },
  });

  // 13e — Check for updates (self-update FR-9): always available, and the ONLY
  // path that reports back a failed or up-to-date check — the launch check is
  // silent (FR-7). Runs a fresh check, then opens the modal on the outcome.
  registerPaletteCommand({
    id: 'check-for-updates',
    glyph: '↑',
    name: 'Check for updates',
    hint: () => {
      const check = useStore.getState().update;
      return check?.updateAvailable ? `${check.latest} available` : 'npm registry';
    },
    run: () => {
      void checkUpdateManually();
    },
  });

  // 13f/13g — Notifications (notifications FR-18): the blocking class first,
  // the noisy class second — the design brief's "non-destructive reads first"
  // ordering. Each hint reads the live toggle; running a row flips it and the
  // muted chip appears/disappears in the same frame.
  registerPaletteCommand({
    id: 'toggle-notify-attention',
    glyph: '◈',
    name: 'Notifications: approvals & questions',
    hint: () => (useNotificationsStore.getState().enabled.attention ? 'on' : 'off'),
    run: () => {
      const st = useNotificationsStore.getState();
      st.setNotifyEnabled('attention', !st.enabled.attention);
    },
  });
  registerPaletteCommand({
    id: 'toggle-notify-turn-done',
    glyph: '◈',
    name: 'Notifications: turn finished',
    hint: () => (useNotificationsStore.getState().enabled.turnDone ? 'on' : 'off'),
    run: () => {
      const st = useNotificationsStore.getState();
      st.setNotifyEnabled('turnDone', !st.enabled.turnDone);
    },
  });

  // audio-cues FR-12: sits directly after the two `Notifications:` commands so
  // the three mute controls read as one group.
  registerPaletteCommand({
    id: 'toggle-sound',
    glyph: '◈',
    name: 'Sound: audio cues',
    hint: () => (useNotificationsStore.getState().soundEnabled ? 'on' : 'off'),
    run: () => {
      const st = useNotificationsStore.getState();
      st.setSoundEnabled(!st.soundEnabled);
    },
  });

  // 14 — Toggle theme (app-shell): flip light/dark, same action as the status-bar glyph.
  registerPaletteCommand({
    id: 'toggle-theme',
    glyph: '☾',
    name: 'Toggle theme',
    hint: () => (useStore.getState().theme === 'dark' ? 'switch to light' : 'switch to dark'),
    run: () => {
      useStore.getState().toggleTheme();
    },
  });

  // FRAN-62 (TC-14): Focus ↔ Detailed for the active session's transcript —
  // the same flip as `v`, persisted per session.
  registerPaletteCommand({
    id: 'toggle-density',
    glyph: '≡',
    name: 'Transcript: toggle Focus / Detailed',
    hint: () => {
      const sessionId = useStore.getState().activeSessionId;
      return resolveDensity(useDensityStore.getState(), sessionId) === 'focus' ? 'now Focus' : 'now Detailed';
    },
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (ctx.activeSessionId === null) return;
      useDensityStore.getState().toggleSessionDensity(ctx.activeSessionId);
    },
  });

  // 15/15b/15c/15d — Shell tab (multiple-shells FR-22): new/close/next act on
  // the active session's SHELL state directly, independent of which main tab
  // is showing — only "new" also switches to SHELL, mirroring flow 2's own
  // "the new chip becomes active" behavior.
  registerPaletteCommand({
    id: 'shell-new',
    glyph: '❯',
    name: 'Shell: new',
    hint: () => '⌘T',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (!ctx.activeSessionId) return;
      const st = useStore.getState();
      st.setFocusedPane('main');
      st.setMainTab('shell');
      void newShell(ctx.activeSessionId);
    },
  });
  registerPaletteCommand({
    id: 'shell-close',
    glyph: '✕',
    name: 'Shell: close',
    hint: () => '⌘W',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (ctx.activeSessionId) closeDisplayedShell(ctx.activeSessionId);
    },
  });
  registerPaletteCommand({
    id: 'shell-next',
    glyph: '⇥',
    name: 'Shell: next',
    hint: () => '⌃⇥',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (ctx.activeSessionId) cycleShell(ctx.activeSessionId, 1);
    },
  });
  // 15e — Open shell pane… (unbound-panes FR-9): the palette's own entry point
  // for a project-rooted shell pane. It names no pane and no project, so it
  // resolves both itself — `openShellPane` fills the first empty pane (else
  // appends), and the project comes from the SecondaryStep below. Needs NO
  // session: a shell pane is rooted at a project, not at a session.
  registerPaletteCommand({
    id: 'open-shell-pane',
    glyph: '❯',
    name: 'Open shell pane…',
    hint: () => 'terminal at a project root',
    enabled: () => shellPaneProjects().length > 0 && canOpenShellPane(paneCount(useStore.getState()), 1),
    run: () => {
      const projects = shellPaneProjects();
      if (projects.length === 0) return;
      // Design brief: the picker is skipped when there is exactly one project
      // to pick — a one-item list is a question with one answer.
      if (projects.length === 1) {
        useStore.getState().openShellPane(projects[0].id);
        return;
      }
      return {
        placeholder: 'pick a project',
        items: projects.map((p) => ({ id: p.id, label: p.name, hint: p.root })),
        onPick: (projectId) => useStore.getState().openShellPane(projectId),
      };
    },
  });

  // No free-text SecondaryStep exists (contract/command-palette.ts), so this
  // flags the session's displayed chip for inline rename instead — see
  // shellActions.ts's requestActiveShellRename for the assumption this rests on.
  registerPaletteCommand({
    id: 'shell-rename',
    glyph: '✎',
    name: 'Shell: rename',
    hint: () => 'double-click a chip',
    enabled: (ctx) => ctx.activeSessionId !== null,
    run: (ctx) => {
      if (ctx.activeSessionId) requestActiveShellRename(ctx.activeSessionId);
    },
  });
}
