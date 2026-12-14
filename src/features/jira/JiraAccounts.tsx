// Settings › Jira — ACCOUNTS (Figma 75 `465:55706`, 75b, 75d–75f, 75h; jira-multi-account FR-36,
// FR-39): one row per account with its state, its next useful action and the rest behind `⋯`. The
// connect form, the name and the removal open in the row's own place, one at a time. The words are
// in jira-settings-accounts.ts.

import { useRef, useState } from 'react';
import type { AppError, Result } from '../../../contract/common';
import type { JiraConnection, JiraConnectionId, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { jiraDisconnect, jiraRenameConnection, jiraTest } from '../../lib/api';
import { severalAccounts } from '../../lib/jira-connections';
import { removeAccount, useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { accountRow, ACTION_LABEL, canAddAccount, labelProblem, removalOf, SECOND_ACCOUNT_READY, withoutLabel, type AccountAction } from './jira-settings-accounts';
import JiraConnectForm from './JiraConnectForm';
import RowMenu from './RowMenu';
import { TicketKey } from './TicketKey';
import './jira-settings.css';

/** The one thing open in the list. */
export type AccountPanel = { kind: 'add' } | { kind: 'token' | 'rename' | 'remove'; id: JiraConnectionId };

export interface JiraAccountsProps {
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  projects: ProjectMeta[];
  now: number;
  panel: AccountPanel | null;
  onPanel: (panel: AccountPanel | null) => void;
  /** Whether a second account can be added (FR-40). */
  secondAccount?: boolean;
}

export default function JiraAccounts({ settings, connections, projects, now, panel, onPanel, secondAccount = SECOND_ACCOUNT_READY }: JiraAccountsProps): JSX.Element {
  const [testing, setTesting] = useState<readonly JiraConnectionId[]>([]);
  const [failed, setFailed] = useState<{ id: JiraConnectionId; message: string } | null>(null);
  const several = severalAccounts(connections);

  /** An action of one account: its failure is said on its own row, and no other changes. */
  async function run<T>(c: JiraConnection, call: () => Promise<Result<T>>): Promise<Result<T>> {
    setFailed(null);
    const r = await call().catch((): Result<T> => ({ ok: false, error: { code: 'INTERNAL', message: 'Could not reach the core.' } as AppError }));
    if (!r.ok) setFailed({ id: c.id, message: withoutLabel(r.error.message, c) });
    return r;
  }

  async function test(c: JiraConnection): Promise<void> {
    setTesting((t) => [...t, c.id]);
    const r = await run(c, () => jiraTest(c.id));
    if (r.ok) useJiraStore.getState().setConnection(r.data);
    setTesting((t) => t.filter((id) => id !== c.id));
  }

  async function disconnect(c: JiraConnection): Promise<void> {
    const r = await run(c, () => jiraDisconnect(c.id));
    if (r.ok) useJiraStore.getState().setConnection(r.data);
  }

  const act = (c: JiraConnection, action: AccountAction) => {
    if (action === 'test') void test(c);
    else if (action === 'disconnect') void disconnect(c);
    else if (action === 'replaceToken' || action === 'reconnect') onPanel({ kind: 'token', id: c.id });
    else onPanel({ kind: action, id: c.id });
  };

  return (
    <section className="jira-settings__section" aria-label={several ? 'Accounts' : 'Account'}>
      <h2 className="jira-settings__eyebrow">{several ? 'Accounts' : 'Account'}</h2>
      {several && <p className="jira-settings__lede">Each account reads and writes with its own API token. Two accounts can share a site.</p>}
      {connections.length === 0 && <p className="jira-settings__lede">Connect a Jira account to pick up tickets. Projects and account settings appear once it is connected.</p>}
      <div className="jira-accounts">
        {connections.length === 0 && <JiraConnectForm submitLabel="Connect" />}
        {connections.map((c) => {
          const open = panel && panel.kind !== 'add' && panel.id === c.id ? panel.kind : null;
          const close = () => onPanel(null);
          const reconnecting = c.tokenSavedAt === undefined;
          // One account that has to sign in again: the form is the next thing to do, as it always was.
          const asks = !several && c.state === 'signed-out' && open === null;
          if (open === 'rename') return <RenameRow key={c.id} account={c} connections={connections} onClose={close} />;
          if (open === 'remove') return <RemoveRow key={c.id} account={c} several={several} settings={settings} connections={connections} projects={projects} onClose={close} />;
          const form = (cancel: boolean) => (
            <JiraConnectForm
              key="token"
              title={reconnecting ? (several ? `Reconnect ${c.label}` : undefined) : several ? `Replace the token for ${c.label}` : undefined}
              account={c}
              canChangeAccount={!secondAccount && !several}
              submitLabel={reconnecting ? 'Reconnect' : 'Replace token'}
              onDone={close}
              onCancel={cancel ? close : undefined}
            />
          );
          if (open === 'token') return <div key={c.id}>{form(true)}</div>;
          const v = accountRow(c, { several, now, testing: testing.includes(c.id), mapped: settings.mappings.filter((m) => m.connectionId === c.id).length });
          return (
            <div key={c.id} className="jira-accounts__item">
              <div className="jira-account">
                <Icon name="plug" size={16} className={`jira-account__plug jira-account__plug--${v.tone}`} />
                <div className="jira-account__text">
                  <span className="jira-account__name-line">
                    <span className="jira-account__name" title={v.title}>
                      {v.title}
                    </span>
                    {v.site && <span className="jira-account__site">{v.site}</span>}
                  </span>
                  <span className={v.tone === 'bad' ? 'jira-account__detail jira-account__detail--bad' : 'jira-account__detail'}>{v.detail}</span>
                  {failed?.id === c.id && <span className="jira-settings__error">{failed.message}</span>}
                </div>
                {!asks && (
                  <Button size="sm" disabled={v.primary.disabled} onClick={() => act(c, v.primary.action)}>
                    {v.primary.label}
                  </Button>
                )}
                <RowMenu
                  label={several ? `More actions for ${c.label}` : 'More actions'}
                  items={v.menu.map((a) => ({ label: ACTION_LABEL[a], danger: a === 'remove', onSelect: () => act(c, a) }))}
                />
              </div>
              {asks && form(false)}
            </div>
          );
        })}
        {panel?.kind === 'add' ? (
          <JiraConnectForm title="Add a Jira account" withName submitLabel="Connect" onDone={() => onPanel(null)} onCancel={() => onPanel(null)} />
        ) : (
          canAddAccount(connections.length, secondAccount) && (
            <button type="button" className="jira-add" onClick={() => onPanel({ kind: 'add' })}>
              <Icon name="plus" size={12} />
              Add a Jira account
            </button>
          )
        )}
      </div>
    </section>
  );
}

/** 75e: the name, in place. Enter or leaving saves, Esc cancels. */
function RenameRow({ account, connections, onClose }: { account: JiraConnection; connections: readonly JiraConnection[]; onClose: () => void }): JSX.Element {
  const [label, setLabel] = useState(account.label);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);
  async function commit(): Promise<void> {
    if (cancelled.current) return;
    const next = label.trim();
    if (next === account.label) return onClose();
    const problem = labelProblem(next, account.id, connections);
    if (problem) return setError(problem);
    const r = await jiraRenameConnection({ connectionId: account.id, label: next }).catch(() => null);
    if (!r?.ok) return setError(r ? withoutLabel(r.error.message, account) : 'Could not reach the core.');
    useJiraStore.getState().setConnection(r.data);
    onClose();
  }
  return (
    <div className="jira-account">
      <Icon name="plug" size={16} className={`jira-account__plug jira-account__plug--${account.state === 'connected' ? 'ok' : 'off'}`} />
      <div className="jira-account__text">
        <input
          className={error ? 'settings-input settings-input--error' : 'settings-input'}
          aria-label={`Name of ${account.label}`}
          aria-invalid={error !== null || undefined}
          autoFocus
          maxLength={60}
          value={label}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key !== 'Escape') return;
            e.preventDefault();
            cancelled.current = true;
            onClose();
          }}
        />
        {error ? <span className="jira-settings__error">{error}</span> : <span className="jira-account__detail">{account.site} · Enter saves, Esc cancels. Two accounts cannot share a name.</span>}
      </div>
    </div>
  );
}

/** 75h: what goes with it, before it goes. */
function RemoveRow({
  account,
  several,
  settings,
  connections,
  projects,
  onClose,
}: {
  account: JiraConnection;
  several: boolean;
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  projects: ProjectMeta[];
  onClose: () => void;
}): JSX.Element {
  const sessions = useStore((s) => s.sessions);
  const names = useJiraStore((s) => s.jiraProjects[account.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = removalOf(account, { settings, connections, projects, names, sessions, several });
  async function remove(): Promise<void> {
    setBusy(true);
    const r = await removeAccount(account.id).catch(() => null);
    if (r?.ok) return onClose();
    setBusy(false);
    setError(r ? withoutLabel(r.error.message, account) : 'Could not reach the core.');
  }
  return (
    <div
      className="jira-remove"
      role="alertdialog"
      aria-label={v.title}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onClose();
      }}
    >
      <p className="jira-remove__title">{v.title}</p>
      {v.rows.map((r) => (
        <p key={r.key} className="jira-remove__row">
          <TicketKey value={r.key} />
          {r.text}
        </p>
      ))}
      {v.more > 0 && <p className="jira-settings__hint">and {v.more} more</p>}
      <p className="jira-settings__hint">{v.note}</p>
      {error && <p className="jira-settings__error">{error}</p>}
      <div className="jira-connect__actions">
        <Button size="sm" variant="danger" busy={busy} onClick={() => void remove()}>
          {v.confirm}
        </Button>
        <Button size="sm" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
