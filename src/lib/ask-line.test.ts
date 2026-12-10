import { describe, expect, it } from 'vitest';
import type { PermissionAsk } from '../../contract/common';
import { askLine } from './ask-line';

function ask(over: Partial<PermissionAsk>): PermissionAsk {
  return {
    toolName: 'Bash',
    summary: 'git push --force',
    inputJson: '{}',
    cwd: '/repo',
    pattern: 'Bash(git push:*)',
    patternLabel: 'git push (any arguments)',
    ...over,
  };
}

describe('askLine', () => {
  it('is the mock\'s own line for a Bash ask', () => {
    expect(askLine(ask({}))).toEqual({ lead: 'Wants to run', code: 'git push --force' });
  });

  it('shortens a file ask to the leaf', () => {
    expect(askLine(ask({ toolName: 'Edit', summary: 'src/lib/api.ts' }))).toEqual({
      lead: 'Wants to edit',
      code: 'api.ts',
    });
  });

  it('names an unknown tool rather than inventing a verb for it', () => {
    expect(askLine(ask({ toolName: 'Playwright', summary: 'click #login' }))).toEqual({
      lead: 'Wants to use Playwright',
      code: 'click #login',
    });
  });

  it('degrades to the lead alone when the ask carries no summary', () => {
    expect(askLine(ask({ summary: '' }))).toEqual({ lead: 'Wants to run', code: '' });
    expect(askLine(ask({ toolName: '', summary: '' }))).toEqual({ lead: 'Wants to use a tool', code: '' });
  });

  it('flattens and truncates a long command', () => {
    const { code } = askLine(ask({ summary: `echo\n${'y'.repeat(200)}` }));
    expect(code.length).toBe(48);
    expect(code.endsWith('…')).toBe(true);
  });
});
