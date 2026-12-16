// permission-actions — hook-diagnostics: the approval card's "why is it asking" line.

import { describe, expect, it } from 'vitest';
import type { PermissionAsk } from '../../contract/common';
import { askReasonLine, cardDecisionActions, inlineDecisionActions } from './permission-actions';

const base: PermissionAsk = {
  toolName: 'Bash',
  summary: 'echo ASKME',
  inputJson: '{}',
  cwd: '/repo',
  pattern: 'Bash(echo:*)',
  patternLabel: 'echo (any arguments)',
};

describe('askReasonLine', () => {
  it('names a project hook and its event', () => {
    expect(
      askReasonLine({
        ...base,
        decisionReason: 'stub-gate: ASKME needs confirmation',
        decisionReasonType: 'hook',
        decisionReasonHookEvent: 'PreToolUse',
      }),
    ).toBe('Project hook (PreToolUse): stub-gate: ASKME needs confirmation');
  });

  it('still names the hook when the CLI omits the event', () => {
    expect(askReasonLine({ ...base, decisionReason: 'gate says ask', decisionReasonType: 'hook' })).toBe(
      'Project hook: gate says ask',
    );
  });

  it('shows any other reason plainly', () => {
    expect(askReasonLine({ ...base, decisionReason: 'matches an ask rule', decisionReasonType: 'rule' })).toBe(
      'matches an ask rule',
    );
    expect(askReasonLine({ ...base, decisionReason: '  untyped reason ' })).toBe('untyped reason');
  });

  it('renders nothing for an old payload or a blank reason', () => {
    expect(askReasonLine(base)).toBeNull();
    expect(askReasonLine({ ...base, decisionReason: '   ', decisionReasonType: 'hook' })).toBeNull();
    // A type with no reason says nothing worth a line.
    expect(askReasonLine({ ...base, decisionReasonType: 'hook', decisionReasonHookEvent: 'PreToolUse' })).toBeNull();
  });
});

describe('inlineDecisionActions', () => {
  it('offers only the once-only decisions, allows first', () => {
    expect(inlineDecisionActions().map((a) => a.decision)).toEqual(['allowOnce', 'denyOnce']);
  });

  it('respects the offered subset', () => {
    expect(inlineDecisionActions(['denyOnce', 'allowAlways']).map((a) => a.decision)).toEqual(['denyOnce']);
    expect(inlineDecisionActions(['allowOnce', 'cancel']).map((a) => a.decision)).toEqual(['allowOnce', 'cancel']);
  });
});

describe('cardDecisionActions (jira-epic-cohorte FR-30)', () => {
  const decisions = (actions: { decision: string }[]) => actions.map((a) => a.decision);

  it('an epic orchestrator ignores saved rules, so its card offers no Always allow nor Always deny', () => {
    expect(decisions(cardDecisionActions(undefined, true))).toEqual(['allowOnce', 'denyOnce']);
    expect(decisions(cardDecisionActions(['allowOnce', 'allowAlways', 'denyOnce', 'denyAlways', 'cancel'], true))).toEqual(['allowOnce', 'denyOnce', 'cancel']);
  });

  it('any other session keeps every action it is offered', () => {
    expect(decisions(cardDecisionActions(undefined, false))).toEqual(['allowOnce', 'allowAlways', 'denyOnce', 'denyAlways']);
  });
});
