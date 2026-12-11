import { describe, expect, it } from 'vitest';
import type { RuntimeMetrics, SessionMeta } from '../../../contract/common';
import type { SessionDerived } from '../../../contract/fleet-board';
import { askPill, attentionNote, contextFraction, diffBlocks, formatLineCount, paneBadgeLabel, rosterContextReadout, rowTitle, runningContextFigure, workLine } from './roster-row';
import { UNKNOWN_METRIC } from './runtime-metrics';

function derived(over: Partial<SessionDerived> = {}): SessionDerived {
  return { fileCount: null, runningAgentCount: 0, addedLines: null, deletedLines: null, ...over };
}

function session(over: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id: 's1',
    name: 'context count bugfix',
    cwd: '/home/u/project',
    model: { id: 'm', label: 'Sonnet 5' },
    status: 'idle',
    contextUsedTokens: 0,
    contextLimitTokens: 0,
    startedAt: 0,
    lastActivityAt: 0,
    permissionMode: 'default',
    runtime: 'native',
    accountId: 'default',
    agentRuntime: 'claude-code',
    protocol: 'anthropic',
    ...over,
  } as SessionMeta;
}

describe('rowTitle', () => {
  it('carries everything 12b took off the row', () => {
    const title = rowTitle(
      session({
        cwd: '/home/u/project',
        model: { id: 'm', label: 'Sonnet 5' },
        contextUsedTokens: 289_000,
        contextLimitTokens: 1_000_000,
        worktree: {
          branch: 'feat/x',
          baseRef: 'main',
          path: '/wt',
          sourceRepoRoot: '/home/u/project',
          createdBranch: true,
          fetched: false,
        },
      }),
      '/home/u',
    );
    expect(title).toContain('context count bugfix');
    expect(title).toContain('~/project');
    expect(title).toContain('feat/x');
    expect(title).toContain('Sonnet 5');
    expect(title).toContain('/1M');
  });

  it('omits the segments that would say nothing', () => {
    const title = rowTitle(session(), '/home/u');
    expect(title).toBe('context count bugfix · ~/project · Sonnet 5');
  });
});

describe('contextFraction', () => {
  it('is 0 when the window is unknown — not full', () => {
    expect(contextFraction(session({ contextUsedTokens: 12_000, contextLimitTokens: 0 }))).toBe(0);
  });

  it('divides, and clamps an over-full window to 1', () => {
    expect(contextFraction(session({ contextUsedTokens: 200_000, contextLimitTokens: 1_000_000 }))).toBeCloseTo(0.2);
    expect(contextFraction(session({ contextUsedTokens: 2_000_000, contextLimitTokens: 1_000_000 }))).toBe(1);
  });
});

describe('workLine', () => {
  it("is the design's own line for a dirty tree", () => {
    expect(workLine(derived({ fileCount: 6, addedLines: 184, deletedLines: 52 }))).toEqual({
      added: 184,
      deleted: 52,
      note: '6 files',
    });
  });

  it('says "file" for one', () => {
    expect(workLine(derived({ fileCount: 1, addedLines: 3, deletedLines: 0 }))?.note).toBe('1 file');
  });

  it('is absent for a clean tree — a row that says "0 files" every time is the repetition 12b removes', () => {
    expect(workLine(derived({ fileCount: 0, addedLines: 0, deletedLines: 0 }))).toBeNull();
  });

  it('is absent while the counts are still unknown', () => {
    expect(workLine(undefined)).toBeNull();
    expect(workLine(derived({ fileCount: null }))).toBeNull();
    // A file count without totals (diff.changed landed, the summary has not).
    expect(workLine(derived({ fileCount: 4 }))).toBeNull();
  });
});

describe('formatLineCount', () => {
  it('prints small counts verbatim', () => {
    expect(formatLineCount(0)).toBe('0');
    expect(formatLineCount(184)).toBe('184');
    expect(formatLineCount(999)).toBe('999');
  });

  it("switches to K at four figures, the design's own +1.2K", () => {
    expect(formatLineCount(1200)).toBe('1.2K');
    expect(formatLineCount(1000)).toBe('1.0K');
  });

  it('drops the decimal past ten thousand', () => {
    expect(formatLineCount(12_400)).toBe('12K');
  });
});

function metrics(over: Partial<RuntimeMetrics> = {}): RuntimeMetrics {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    contextTokens: null,
    contextWindow: null,
    contextBasis: 'unknown',
    costUsd: null,
    costBasis: 'unknown',
    measuredAt: 0,
    stale: false,
    ...over,
  };
}

describe('rosterContextReadout (pi-models-metrics §6: no Claude context fallback for Pi)', () => {
  it('reads the legacy fields for a non-Pi session, unchanged', () => {
    const s = session({ contextUsedTokens: 200_000, contextLimitTokens: 1_000_000 });
    expect(rosterContextReadout(s)).toEqual({ fraction: 0.2, usedLabel: '200K', windowLabel: '1M' });
  });

  it('is null for a non-Pi session with no window — never a bar at zero', () => {
    expect(rosterContextReadout(session({ contextLimitTokens: 0 }))).toBeNull();
  });

  it('reads session.metrics for a Pi session — NEVER contextUsedTokens/contextLimitTokens', () => {
    const s = session({
      agentRuntime: 'pi',
      contextUsedTokens: 999_999, // a legacy value that must be ignored outright
      contextLimitTokens: 999_999,
      metrics: metrics({ contextTokens: 84_000, contextWindow: 200_000, contextBasis: 'reported' }),
    });
    expect(rosterContextReadout(s)).toEqual({ fraction: 0.42, usedLabel: '84K', windowLabel: '200K' });
  });

  it('is null for a Pi session before metrics arrive, or with an unknown value', () => {
    expect(rosterContextReadout(session({ agentRuntime: 'pi' }))).toBeNull();
    expect(rosterContextReadout(session({ agentRuntime: 'pi', metrics: metrics({ contextTokens: 1_000, contextWindow: null }) }))).toBeNull();
  });
});

describe('runningContextFigure', () => {
  it('matches the legacy format for a non-Pi session', () => {
    expect(runningContextFigure(session({ contextUsedTokens: 200_000, contextLimitTokens: 1_000_000 }))).toBe('200K/1M');
    expect(runningContextFigure(session({ contextUsedTokens: 200_000, contextLimitTokens: 0 }))).toBe('200K');
  });

  it('is an em dash for a Pi session with nothing reported yet — never a fabricated 0', () => {
    expect(runningContextFigure(session({ agentRuntime: 'pi' }))).toBe(UNKNOWN_METRIC);
  });

  it('formats a Pi session with a known window, and falls back to the bare count without one', () => {
    const withWindow = session({ agentRuntime: 'pi', metrics: metrics({ contextTokens: 84_000, contextWindow: 200_000 }) });
    expect(runningContextFigure(withWindow)).toBe('84K/200K');
    const withoutWindow = session({ agentRuntime: 'pi', metrics: metrics({ contextTokens: 84_000, contextWindow: null }) });
    expect(runningContextFigure(withoutWindow)).toBe('84K');
  });
});

describe('paneBadgeLabel', () => {
  it('names the two-pane positions, and numbers the rest', () => {
    expect(paneBadgeLabel(0)).toBe('P1');
    expect(paneBadgeLabel(3)).toBe('P4');
  });
});

describe('attentionNote', () => {
  it('says what a NEEDS YOU row with no inline ask is waiting on', () => {
    expect(attentionNote(session({ status: 'error', errorMessage: 'boom' }))).toBe('boom');
    expect(attentionNote(session({ status: 'error' }))).toBe('The turn failed.');
    expect(attentionNote(session({ status: 'awaiting_input' }))).toBe('Asked you a question.');
    expect(attentionNote(session({ status: 'awaiting_approval' }))).toBe('Waiting on an approval.');
  });
});

describe('attentionNote — what is asked, not that something is', () => {
  it('quotes the pending question, and falls back without one', () => {
    expect(attentionNote(session({ status: 'awaiting_input' }), 'Which base branch?')).toBe('Which base branch?');
    expect(attentionNote(session({ status: 'awaiting_input' }))).toBe('Asked you a question.');
  });

  it('gives the first non-empty line of a failure', () => {
    expect(attentionNote(session({ status: 'error', errorMessage: '\n  boom\nat x.ts:3' }))).toBe('boom');
    expect(attentionNote(session({ status: 'error', errorMessage: '  ' }))).toBe('The turn failed.');
  });
});

describe('diffBlocks', () => {
  const shape = (a: number, d: number) => diffBlocks(a, d).map((k) => k[0]).join('');

  it('splits five blocks in proportion', () => {
    expect(shape(184, 52)).toBe('aaaad');
    expect(shape(10, 10)).toBe('aaadd');
    expect(shape(8, 0)).toBe('aaaaa');
    expect(shape(0, 8)).toBe('ddddd');
  });

  it('never loses a side that changed', () => {
    expect(shape(5000, 1)).toBe('aaaad');
    expect(shape(1, 5000)).toBe('adddd');
  });

  it('is neutral when no line was counted', () => {
    expect(shape(0, 0)).toBe('nnnnn');
  });
});

describe('askPill', () => {
  const ask = (toolName: string, summary: string) => ({ toolName, summary, inputJson: '{}', cwd: '/r', pattern: '', patternLabel: '' });

  it('prompts a shell command', () => {
    expect(askPill(ask('Bash', 'git push origin main'))).toEqual({ prefix: '$', text: 'git push origin main' });
  });

  it('names any other tool before what it acts on', () => {
    expect(askPill(ask('Edit', 'src/a/b.ts'))).toEqual({ prefix: 'Edit', text: 'b.ts' });
  });

  it('shows the tool where there is no command', () => {
    expect(askPill(ask('mcp__linear__create_issue', ''))).toEqual({ prefix: 'mcp', text: 'linear · create_issue' });
    expect(askPill(ask('Playwright', ' '))).toEqual({ prefix: null, text: 'Playwright' });
    expect(askPill(ask('', ''))).toEqual({ prefix: null, text: 'a tool' });
  });
});
