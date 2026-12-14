// jira-multi-account FR-48 (MJ-8, FRAN-101) — Figma 78 `467:56852`, 78a, 78b and 79b: the account
// line, and what is wrong with the account with its one action. Neutral text: colour is state, an
// account is told by its name. Every word is decided in ticket-account.ts.

import { Button } from '../../ui/Button';
import { requestJiraSettings } from './settings-request';
import type { AccountProblem, TicketAccount } from './ticket-account';
import './ticket-account.css';

export function AccountLine({ account }: { account: TicketAccount }): JSX.Element | null {
  if (!account.name) return null;
  return (
    <div className="ticket-account">
      <span className="ticket-account__name truncate" title={account.name}>
        {account.name}
      </span>
      <span className="ticket-account__site truncate">{account.site}</span>
    </div>
  );
}

export function AccountProblemLine({ problem, onRetry }: { problem: Pick<AccountProblem, 'text' | 'action'>; onRetry?: () => void }): JSX.Element {
  const { text, action } = problem;
  const run = action?.to === 'settings' ? () => requestJiraSettings() : onRetry;
  return (
    <div className="ticket-account__problem" role="status">
      <span>{text}</span>
      {action && run && (
        <Button size="sm" variant="secondary" onClick={run}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
