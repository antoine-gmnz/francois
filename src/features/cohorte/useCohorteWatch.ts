// cohorte-native-v4 FR-22 — run detection for every open project root and every
// session cwd. A linked worktree is its own root when it holds the markers, and
// resolves to the main checkout only when it does not (FR-4, worktree-first).

import { useEffect } from 'react';
import { useStore } from '../../lib/store';
import { detectDir, forgetClosedDirs } from './cohorteFeed';

export function useCohorteWatch(): void {
  const projects = useStore((s) => s.projects);
  const sessions = useStore((s) => s.sessions);
  const dirs = [...new Set([...projects.map((p) => p.root), ...sessions.map((s) => s.cwd)])].filter((d) => d !== '').sort();
  const key = dirs.join('\n');
  useEffect(() => {
    const open = key.split('\n').filter((d) => d !== '');
    forgetClosedDirs(open);
    for (const d of open) void detectDir(d);
  }, [key]);
}
