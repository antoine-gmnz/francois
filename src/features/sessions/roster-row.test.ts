import { describe, expect, it } from 'vitest';
import type { RuntimeMetrics, SessionMeta } from '../../../contract/common';
import { askPill, attentionNote, contextFraction, paneBadgeLabel, rosterContextReadout, rowTitle, runningContextFigure } from './roster-row';
import { UNKNOWN_METRIC } from './runtime-metrics';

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
