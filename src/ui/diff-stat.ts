// What a session's working tree carries, as five blocks and two figures (Figma "Diffstat"). Pure;
// DiffStat.tsx draws it, for the roster's settled rows (FRAN-69) and the fleet cards (FRAN-85).

import type { SessionDerived } from '../../contract/fleet-board';

/**
 * What this session's working tree is carrying.
 * `null` ⇒ there is nothing to say and the line is not rendered — a clean tree
 * is the normal state of a session you have finished with, and a row that says
 * "0 files" every time is the repetition 12b exists to remove.
 *
 * Note the design also draws a "ready to review" variant for a clean tree with
 * committed work. That needs a commits-ahead probe the roster does not run (see
 * GitBrief.ahead, which only `francois:project:repoBrief` produces), so a clean
 * tree renders no line at all rather than a claim this cannot substantiate.
 */
export interface WorkLine {
  added: number;
  deleted: number;
  note: string;
}

export function workLine(derived: SessionDerived | undefined): WorkLine | null {
  if (!derived) return null;
  const { fileCount, addedLines, deletedLines } = derived;
  if (fileCount === null || fileCount <= 0) return null;
  if (addedLines === null || deletedLines === null) return null;
  return {
    added: addedLines,
    deleted: deletedLines,
    note: `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`,
  };
}

/** Compact line count — the design's own `+1.2K` for four figures and up. */
export function formatLineCount(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1) : Math.round(k)}K`;
}

/** FRAN-69: how many blocks the diffstat draws. */
export const DIFF_BLOCKS = 5;

export type DiffBlock = 'add' | 'del' | 'none';

/**
 * The 5-block diffstat: additions first, in proportion. A side that changed at all keeps at least
 * one block, so a one-line deletion in a large diff still shows red. No counted line (a rename, a
 * binary file) draws five neutral blocks.
 */
export function diffBlocks(added: number, deleted: number): DiffBlock[] {
  const total = added + deleted;
  if (total <= 0) return Array<DiffBlock>(DIFF_BLOCKS).fill('none');
  const share = Math.round((added / total) * DIFF_BLOCKS);
  const adds = Math.min(deleted > 0 ? DIFF_BLOCKS - 1 : DIFF_BLOCKS, Math.max(added > 0 ? 1 : 0, share));
  return Array.from({ length: DIFF_BLOCKS }, (_, i) => (i < adds ? 'add' : 'del'));
}
