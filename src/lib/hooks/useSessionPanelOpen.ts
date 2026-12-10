// The session panel's effective open state at the current window width — the one reader App,
// SessionHeader and SplitPane share, so the toggle never reads "on" over a panel the width rule
// keeps closed (orchestrator design brief §Responsive, `sessionPanelOpenFor`).

import { selectSessionPanelOpen } from '../sessionPanelStore';
import { useStore } from '../store';
import { useWindowWidth } from './useWindowWidth';

export function useSessionPanelOpen(): boolean {
  const width = useWindowWidth();
  return useStore((s) => selectSessionPanelOpen(s, width));
}
