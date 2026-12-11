import { describe, expect, it } from 'vitest';
import { CREATE_PR_PROMPT, createPrAvailability, createRequestPrompt } from './create-pr';

describe('createPrAvailability', () => {
  it('is available on an idle session', () => {
    expect(createPrAvailability({ status: 'idle', agentRuntime: 'claude-code' })).toEqual({ available: true });
  });

  it.each(['starting', 'running', 'awaiting_approval', 'awaiting_input'] as const)('waits for the turn while %s', (status) => {
    const res = createPrAvailability({ status, agentRuntime: 'claude-code' });
    expect(res.available).toBe(false);
    expect(res.reason).toMatch(/turn/i);
  });

  it('refuses a retired session', () => {
    expect(createPrAvailability({ status: 'idle', agentRuntime: 'pi' }).available).toBe(false);
  });

  it('refuses when no session is selected', () => {
    expect(createPrAvailability(null).available).toBe(false);
  });
});

describe('CREATE_PR_PROMPT', () => {
  it('asks the agent to commit, push and open the PR', () => {
    expect(CREATE_PR_PROMPT).toMatch(/commit/i);
    expect(CREATE_PR_PROMPT).toMatch(/push/i);
    expect(CREATE_PR_PROMPT).toMatch(/gh pr create/);
  });
});

describe('createRequestPrompt title prefix (jira-tickets FR-36.1)', () => {
  it('leaves the prompt byte-identical without a prefix', () => {
    expect(createRequestPrompt('github')).toBe(CREATE_PR_PROMPT);
    expect(createRequestPrompt('github', {})).toBe(CREATE_PR_PROMPT);
  });

  it('asks for the key-prefixed title on GitHub and GitLab', () => {
    expect(createRequestPrompt('github', { titlePrefix: 'ORB-412: ' })).toBe(
      `${CREATE_PR_PROMPT}\n\nStart the pull request title with \`ORB-412: \`.`,
    );
    expect(createRequestPrompt('gitlab', { titlePrefix: 'ORB-412: ' })).toMatch(/Start the merge request title with `ORB-412: `\.$/);
    expect(createRequestPrompt('unknown', { titlePrefix: 'X: ' })).toBeNull();
  });
});
