// Settings › Jira — the connect form (Figma 75c `468:57348`, 75d `468:57371`, 75e `468:57420`;
// jira-multi-account FR-3, FR-36): the first account, another one, or a new token for one that is
// there, whose site and email are then its identity and only read. The token lives in this input
// only: it is cleared at each submit, refused or not.

import { useState } from 'react';
import type { JiraConnection } from '../../../contract/jira-tickets';
import { connectAccount, connectReplacingFirst } from '../../lib/jiraStore';
import { Button } from '../../ui/Button';
import { SettingsField } from '../../ui/Settings';
import { connectProblem, EMPTY_DRAFT, submission, type ConnectDraft, type ConnectField } from './jira-settings-accounts';
import './jira-settings.css';

export interface JiraConnectFormProps {
  title?: string;
  /** The account whose token is replaced; absent for a new one. */
  account?: JiraConnection;
  /** FR-11, until a second account can be added: another site or email takes this account's place. */
  canChangeAccount?: boolean;
  withName?: boolean;
  submitLabel: string;
  onDone?: () => void;
  /** Absent: the form is all there is to do. */
  onCancel?: () => void;
}

export default function JiraConnectForm({ title, account, canChangeAccount = false, withName = false, submitLabel, onDone, onCancel }: JiraConnectFormProps): JSX.Element {
  const [draft, setDraft] = useState<ConnectDraft>({ ...EMPTY_DRAFT, site: account?.site ?? '', email: account?.email ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: ConnectField | null; message: string } | null>(null);
  const fixed = account !== undefined && !canChangeAccount;

  async function submit(): Promise<void> {
    const { input, cleared } = submission(draft, fixed ? account.id : null);
    setDraft(cleared);
    setBusy(true);
    setError(null);
    try {
      const r = await (canChangeAccount ? connectReplacingFirst(input) : connectAccount(input));
      if (r.ok) onDone?.();
      else setError(connectProblem(r.error, input.site));
    } catch {
      setError({ field: null, message: 'Could not reach the core.' });
    } finally {
      setBusy(false);
    }
  }

  const field = (f: ConnectField, label: string, input: React.InputHTMLAttributes<HTMLInputElement>, hint?: string) => {
    const bad = error?.field === f;
    const mono = f === 'site' || f === 'token';
    return (
      <SettingsField label={label} className={f === 'site' && !withName ? 'jira-connect__wide' : undefined} hint={bad ? <span className="jira-settings__error">{error.message}</span> : hint}>
        <input
          className={['settings-input', mono && 'settings-input--mono', bad && 'settings-input--error'].filter(Boolean).join(' ')}
          spellCheck={false}
          aria-invalid={bad || undefined}
          value={draft[f]}
          onChange={(e) => setDraft((d) => ({ ...d, [f]: e.target.value }))}
          {...input}
        />
      </SettingsField>
    );
  };

  return (
    <form
      className="jira-connect"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onCancel) return;
        e.preventDefault();
        onCancel();
      }}
    >
      {title && <h3 className="jira-connect__title">{title}</h3>}
      <div className="jira-connect__grid">
        {withName && field('label', 'Name', { autoFocus: true, maxLength: 60 }, 'Shown wherever two accounts could be confused. Defaults to the site.')}
        {field('site', 'Site', { placeholder: 'acme.atlassian.net', readOnly: fixed })}
        {field('email', 'Email', { type: 'email', placeholder: 'you@company.com', readOnly: fixed })}
        {field('token', 'API token', { type: 'password', autoComplete: 'off', placeholder: account ? 'Paste the new token' : 'Paste your token', autoFocus: account !== undefined && onCancel !== undefined })}
      </div>
      <p className="jira-settings__hint">Create an API token without scopes at id.atlassian.com/manage-profile/security/api-tokens</p>
      {error && error.field === null && <p className="jira-settings__error">{error.message}</p>}
      <div className="jira-connect__actions">
        <Button type="submit" variant="primary" size="sm" disabled={busy || !draft.site.trim() || !draft.email.trim() || !draft.token.trim()}>
          {busy ? 'Connecting…' : submitLabel}
        </Button>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
