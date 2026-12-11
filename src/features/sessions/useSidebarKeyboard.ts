import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Pane } from '../../lib/store';
import type { CursorRow } from './useRowCursorClamp';

export interface UseSidebarKeyboardOptions {
  focusedPane: Pane;
  visible: readonly CursorRow[];
  rowCursor: number;
  setRowCursor: Dispatch<SetStateAction<number>>;
  sidebarFilter: string | null;
  setSidebarFilter: (f: string | null) => void;
  filterRef: RefObject<HTMLInputElement>;
  newSessionOpen: boolean;
  /** cloud-sessions FR-14: the adopt modal owns ↑/↓ (its list) while it is up. */
  adoptCloudOpen: boolean;
  projectsOpen: boolean;
  /** True while the row context menu is open. */
  menuOpen: boolean;
  /** session-settings-sheet FR-19: true while the settings sheet is up — pane [1] keys are off. */
  sessionSettingsOpen: boolean;
  /** Enter on the cursored row, by row id. `false` ⇒ it opened nothing in the main pane (a fold). */
  activateRow: (id: string) => boolean;
  setFocusedPane: (p: Pane) => void;
}

/** Keyboard handling for pane [1] and its filter input (FR-16/17/20). */
export function useSidebarKeyboard(options: UseSidebarKeyboardOptions): void {
  const {
    focusedPane,
    visible,
    rowCursor,
    setRowCursor,
    sidebarFilter,
    setSidebarFilter,
    filterRef,
    newSessionOpen,
    adoptCloudOpen,
    projectsOpen,
    menuOpen,
    sessionSettingsOpen,
    activateRow,
    setFocusedPane,
  } = options;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (newSessionOpen || adoptCloudOpen || projectsOpen || menuOpen || sessionSettingsOpen) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const inFilter = activeEl === filterRef.current;
      const inOtherInput = !!activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') && !inFilter;
      if (inOtherInput) return;
      if (focusedPane !== 'sidebar' && !inFilter) return;

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          setRowCursor((c) => Math.min(c + 1, Math.max(0, visible.length - 1)));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setRowCursor((c) => Math.max(c - 1, 0));
          break;
        case 'Enter':
          if (visible.length > 0 && visible[rowCursor]) {
            e.preventDefault();
            if (activateRow(visible[rowCursor].id)) setFocusedPane('main'); // FR-17: commit AND jump into the conversation
          }
          break;
        case '/':
          if (!inFilter) {
            e.preventDefault();
            setSidebarFilter('');
            requestAnimationFrame(() => filterRef.current?.focus());
          }
          break;
        case 'Escape':
          if (inFilter) {
            e.preventDefault();
            setSidebarFilter(null);
            filterRef.current?.blur();
          }
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    focusedPane,
    visible,
    rowCursor,
    sidebarFilter,
    newSessionOpen,
    adoptCloudOpen,
    projectsOpen,
    menuOpen,
    sessionSettingsOpen,
    setRowCursor,
    setSidebarFilter,
    setFocusedPane,
    activateRow,
    filterRef,
  ]);
}
