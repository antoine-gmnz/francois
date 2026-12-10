// The app bar — redesign "Graphite & Signal", Figma "App bar" (126:2, Sessions
// variant): the one app-level strip, laid out as a 3-column grid so the command
// search sits genuinely centered regardless of what either side weighs (the
// grid is this turn's stand-in for the mock's absolute centering — same
// result, no overlap math). Left to right:
//  · LEFT   — the mark + wordmark, then the Overview / Sessions / GitHub / Code nav;
//  · CENTER — the command search (it IS the palette's trigger);
//  · RIGHT  — the notification-mute chip (not in the design), the plan-usage
//             icon (opens a popover with the meters — too many Claude Code
//             accounts made them too wide to show inline), the running
//             version and, only when a newer one exists, the update button, a
//             divider, the pane-layout segments (Sessions view only) + a
//             second divider, the theme/settings tools, the account avatar,
//             and — Windows/Linux only, the window is frameless there — a
//             third divider and the native caption buttons (WindowControls.tsx).
//
// Everything here is app-scoped; everything session-scoped lives in the session
// header (SessionHeader.tsx) above the transcript. Nothing in this bar animates
// on its own (usage-bar FR-25) — permanent chrome that repaints forever is
// exactly what a software-composited webview cannot afford. The one motion is
// click-driven: the nav's indicator slides to the chosen view, the same
// treatment as the session header's view switcher.
//
// What moved, and where it stayed reachable:
//  · the old `Agents` nav pill → the roster footer strip, `3`, and ⌘K;
//  · the `+` new-session button → the roster header `+`, the rail, and `n`;
//  · the `N waiting` chip → the Overview pill's attention badge (clicking the
//    badge still jumps to the longest-waiting session).
//
// Frameless-window dragging (Windows/Linux, rework-topbar): Tauri only starts a
// window drag when the mousedown target itself carries
// `data-tauri-drag-region` — put on the header and the non-interactive left
// group, never on a button — so every control keeps working. A double-click on
// the drag region toggles maximize, matching the native caption's own gesture.
// On Windows that whole path is pre-empted by `app-region: drag` (app-bar.css),
// which drags natively even while the JS thread is blocked; the attribute and
// the double-click handler remain for Linux, whose WebKitGTK ignores it.

import { getCurrentWindow } from '@tauri-apps/api/window';
import { Code2, GitPullRequest, LayoutDashboard, MessagesSquare } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { accountDisplayLabel, accountNeedsLogin, findAccount, usageAccountId } from '../features/accounts/accounts';
import { NotifyMutedChip } from '../features/notifications/NotifyMutedChip';
import { togglePalette } from '../features/palette/palette';
import { UpdateChip } from '../features/update/UpdateChip';
import LayoutToggle from '../features/usage/LayoutToggle';
import UsageMeters from '../features/usage/UsageMeters';
import { usePendingOrchestratorIds } from '../lib/hooks/usePendingOrchestratorIds';
import { useWindowWidth } from '../lib/hooks/useWindowWidth';
import { focusedSessionId } from '../lib/layoutStore';
import { sessionNeedsYou } from '../lib/orchestrator-attention';
import { hasTauriRuntime, IS_MAC } from '../lib/platform';
import { useStore } from '../lib/store';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Kbd } from '../ui/Kbd';
import { Logo } from '../ui/Logo';
import { accountInitials, activeNav } from './app-bar';
import { useActiveRepositoryInfo } from '../lib/hooks/useRepositoryInfo';
import { repositoryLabels } from '../lib/repository-provider';
import './app-bar.css';
import { layoutDisplay, topbarTier } from './topbar';
import { WindowControls } from './WindowControls';

/**
 * Tauri only drags the window on a mousedown that lands on the
 * `data-tauri-drag-region` element itself — a click that bubbled up from a
 * button doesn't count, so no explicit exclusion is needed here. Windows/Linux
 * only: macOS keeps its native title bar above this component entirely.
 */
function dragDoubleClick(e: MouseEvent<HTMLElement>) {
  if (IS_MAC || !hasTauriRuntime()) return;
  if (!(e.target instanceof HTMLElement) || !('tauriDragRegion' in e.target.dataset)) return;
  void getCurrentWindow().toggleMaximize();
}

export interface AppBarProps {
  appVersion: string;
}

export default function AppBar({ appVersion }: AppBarProps) {
  const repo = useActiveRepositoryInfo();
  const repository = repositoryLabels(repo ? repo.provider : 'unknown');
  const sessions = useStore((s) => s.sessions);
  const mainTab = useStore((s) => s.mainTab);
  const setMainTab = useStore((s) => s.setMainTab);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const setActiveSessionId = useStore((s) => s.setActiveSessionId);
  const setProjectsOpen = useStore((s) => s.setProjectsOpen);
  // Settings is open while either of its flags is up (settings/settings-nav.ts).
  const settingsOpen = useStore((s) => s.projectsOpen || s.accountsOpen);
  const toggleSettings = () => {
    if (!settingsOpen) return setProjectsOpen(true);
    setProjectsOpen(false);
    useStore.getState().setAccountsOpen(false);
  };
  const theme = useStore((s) => s.theme);
  const toggleTheme = useStore((s) => s.toggleTheme);
  const tier = topbarTier(useWindowWidth());

  // Fleet-wide on purpose: the parked session is usually NOT the one on screen. An orchestrator
  // whose plan waits on you counts too (orchestrator FR-21).
  const pendingPlans = usePendingOrchestratorIds();
  const waiting = sessions.filter((s) => sessionNeedsYou(s, pendingPlans));
  const nav = activeNav(mainTab);
  const { navRef, indicator } = useNavIndicator(nav);

  const go = (tab: 'overview' | 'session' | 'github' | 'code') => {
    if (settingsOpen) toggleSettings(); // the nav leaves Settings
    setFocusedPane('main');
    setMainTab(tab);
  };

  // "Go answer the thing that has been waiting longest" — the only useful reading of a count.
  const jumpToOldestWaiting = () => {
    const oldest = waiting.reduce((a, b) => (a.lastActivityAt <= b.lastActivityAt ? a : b));
    setActiveSessionId(oldest.id);
    go('session');
  };

  return (
    <header className="app-bar" data-tauri-drag-region onDoubleClick={dragDoubleClick}>
      <div className="app-bar__left" data-tauri-drag-region>
        <div className="app-bar__brand">
          <Logo size={20} />
          <span className="app-bar__wordmark">Francois</span>
        </div>

        <nav className="app-bar__nav" aria-label="views" ref={navRef}>
          <span
            className={indicator ? 'app-bar__nav-indicator' : 'app-bar__nav-indicator app-bar__nav-indicator--hidden'}
            style={indicator ? { transform: `translateX(${indicator.left}px)`, width: indicator.width } : undefined}
            aria-hidden
          />
          <button
            type="button"
            className={nav === 'overview' ? 'app-bar__nav-item app-bar__nav-item--on' : 'app-bar__nav-item'}
            title="cross-project dashboard · o"
            onClick={() => go('overview')}
          >
            <LayoutDashboard className="app-bar__nav-icon" size={14} aria-hidden />
            Overview
            {waiting.length > 0 && (
              <span
                className="app-bar__badge"
                title={`${waiting.length} waiting on you — jump to the longest-waiting`}
                onClick={(e) => {
                  e.stopPropagation();
                  jumpToOldestWaiting();
                }}
              >
                {waiting.length}
              </span>
            )}
          </button>
          <button
            type="button"
            className={nav === 'sessions' ? 'app-bar__nav-item app-bar__nav-item--on' : 'app-bar__nav-item'}
            title="the selected session · 2"
            onClick={() => go('session')}
          >
            <MessagesSquare className="app-bar__nav-icon" size={14} aria-hidden />
            Sessions
          </button>
          <button
            type="button"
            className={nav === 'github' ? 'app-bar__nav-item app-bar__nav-item--on' : 'app-bar__nav-item'}
            title={`${repository.requests.toLowerCase()}, commits and branches`}
            onClick={() => go('github')}
          >
            <GitPullRequest className="app-bar__nav-icon" size={14} aria-hidden />
            {repository.name}
          </button>
          {/* code-editor FR-1: after GitHub, no single-key shortcut. */}
          <button
            type="button"
            className={nav === 'code' ? 'app-bar__nav-item app-bar__nav-item--on' : 'app-bar__nav-item'}
            title="file explorer + editor"
            onClick={() => go('code')}
          >
            <Code2 className="app-bar__nav-icon" size={14} aria-hidden />
            Code
          </button>
        </nav>
      </div>

      <button type="button" className="app-bar__search" onClick={() => togglePalette()} title="Command palette · ⌘K">
        <Icon name="search" size={14} />
        <span className="app-bar__search-text truncate">Jump to a session, run a command…</span>
        <Kbd keys="⌘K" />
      </button>

      <div className="app-bar__right">
        <NotifyMutedChip />
        <UsageMeters />
        <UpdateChip appVersion={appVersion} />

        <span className="app-bar__divider" />

        {nav === 'sessions' && (
          <>
            {layoutDisplay(tier) === 'segments' ? <LayoutToggle divider={false} /> : <LayoutToggle variant="menu" divider={false} />}
            <span className="app-bar__divider" />
          </>
        )}

        <div className="app-bar__tools">
          <IconButton title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleTheme}>
            <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={16} />
          </IconButton>
          <IconButton title="Settings" on={settingsOpen} onClick={toggleSettings}>
            <Icon name="cog" size={16} />
          </IconButton>
        </div>

        <AccountAvatar />

        {!IS_MAC && hasTauriRuntime() && (
          <>
            <span className="app-bar__divider" />
            <WindowControls />
          </>
        )}
      </div>
    </header>
  );
}

/**
 * The nav's sliding indicator: measured off the `--on` item after layout, and
 * re-measured when the nav resizes (font load, badge appearing). Transitions
 * are enabled only once the first rect is placed, so mount never animates in.
 */
function useNavIndicator(nav: string) {
  const navRef = useRef<HTMLElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>('.app-bar__nav-item--on');
      setIndicator(on ? { left: on.offsetLeft, width: on.offsetWidth } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const raf = requestAnimationFrame(() => el.classList.add('app-bar__nav--ready'));
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [nav]);
  return { navRef, indicator };
}

/** The focused session's account as a 26px initials disc; opens the Accounts modal. */
function AccountAvatar() {
  const accounts = useStore((s) => s.accounts);
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => focusedSessionId(s));
  const setAccountsOpen = useStore((s) => s.setAccountsOpen);
  if (accounts.length === 0) return null;
  const account = findAccount(accounts, usageAccountId(accounts, sessions, activeSessionId));
  if (!account) return null;
  const label = accountDisplayLabel(account);
  const needsLogin = accountNeedsLogin(account);
  return (
    <button
      type="button"
      className={needsLogin ? 'app-bar__avatar app-bar__avatar--alert' : 'app-bar__avatar'}
      title={needsLogin ? `${label} — needs re-login · manage accounts` : `${label} · manage accounts`}
      onClick={() => setAccountsOpen(true)}
    >
      {accountInitials(label)}
    </button>
  );
}
