// A collapsed orchestrator card hides its fleet's tree in the roster.

import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../../../contract/common';
import type { TreeLine } from './orchestrator-placement';
import { COLLAPSED_TREES_KEY, foldTrees, foldedSummary, loadCollapsedTrees, parseCollapsedTrees, toggleCollapsedTree } from './tree-fold';

const child = (id: string) => ({ id }) as SessionMeta;
const line = (id: string, kind: TreeLine['kind'] = 'done', withChild = true): TreeLine => ({
  id: `step:o:${id}`,
  name: id,
  number: 1,
  kind,
  ask: null,
  child: withChild ? child(id) : null,
  after: [],
});

describe('foldTrees', () => {
  const trees = new Map([
    ['o', [line('a'), line('b', 'active'), line('c', 'queued', false)]],
    ['p', [line('d')]],
  ]);

  it('returns the trees untouched when nothing is collapsed', () => {
    expect(foldTrees(trees, new Set(), new Set())).toBe(trees);
  });

  it('empties a collapsed tree and leaves the others whole', () => {
    const folded = foldTrees(trees, new Set(['o']), new Set());
    expect(folded.get('o')).toEqual([]);
    expect(folded.get('p')).toBe(trees.get('p'));
  });

  it('keeps the open session’s line visible in a collapsed tree', () => {
    const folded = foldTrees(trees, new Set(['o']), new Set(['b']));
    expect(folded.get('o')?.map((l) => l.name)).toEqual(['b']);
  });

  it('ignores a collapsed id with no tree', () => {
    expect(foldTrees(trees, new Set(['gone']), new Set())).toBe(trees);
  });
});

describe('foldedSummary', () => {
  it('counts the steps and calls out what needs you or failed', () => {
    expect(foldedSummary([line('a'), line('b', 'needsYou'), line('c', 'failed'), line('d', 'blocked')])).toBe('4 sessions · 1 needs you · 2 failed');
  });

  it('is singular for one step', () => {
    expect(foldedSummary([line('a')])).toBe('1 session');
  });
});

describe('collapse record', () => {
  it('parses a list of ids and degrades to empty', () => {
    expect([...parseCollapsedTrees('["a","b",3]')]).toEqual(['a', 'b']);
    expect(parseCollapsedTrees(null).size).toBe(0);
    expect(parseCollapsedTrees('{').size).toBe(0);
    expect(parseCollapsedTrees('{"a":1}').size).toBe(0);
  });

  it('never throws on load and owns its key', () => {
    expect(() => loadCollapsedTrees()).not.toThrow();
    expect(COLLAPSED_TREES_KEY).toBe('francois.collapsedOrchestratorTrees');
  });

  it('toggles an id and drops the ids of orchestrators that no longer exist', () => {
    const next = toggleCollapsedTree(new Set(['gone', 'p']), 'o', new Set(['o', 'p']));
    expect([...next].sort()).toEqual(['o', 'p']);
    expect([...toggleCollapsedTree(next, 'o', new Set(['o', 'p']))]).toEqual(['p']);
  });
});
