// jira-tickets FR-6–FR-12 (JI-3, FRAN-30) — Settings › App › Jira (Figma 66 `338:32331`, light
// L66 `343:33728`). In order: the connection card, Projects ↔ repositories, what "Pick up a
// ticket" lists, branch and session names, acceptance criteria, what Francois may write — and,
// when a mapped project has cohorte ≥ 4.2, WITH COHORTE between the projects and the query
// (jira-cohorte-bridge FR-21–FR-23, JI-12, Figma 70 / L70). Every
// edit saves when its field is left (`jira_saveSettings`); the core re-validates and returns
// what it saved, which becomes the page's state.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppError } from '../../../contract/common';
import type { JiraCohorteSettings } from '../../../contract/jira-cohorte-bridge';
import type { CriteriaSource, JiraConnection, JiraConnectInput, JiraConnectionId, JiraConnectionOptions, JiraProjectRef, JiraSettings, JiraStatusesData } from '../../../contract/jira-tickets';
import { cohorteDetect, jiraCohorteSettings, jiraDisconnect, jiraList, jiraProjects, jiraProjectStatuses, jiraSaveCohorteSettings, jiraSaveSettings, jiraStatus, jiraTest } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { firstConnection } from '../../lib/jira-connections';
import { optionsOf, withOptions } from '../../lib/jira-resolve';
import { connectReplacingFirst, hydrateJira, useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { SettingsField, SettingsHeader, SettingsSelect } from '../../ui/Settings';
import { cohorteSection, mappedRoots, preselectedSettings } from './cohorte-settings';
import JiraCohorte from './JiraCohorte';
import JiraMappings from './JiraMappings';
import JiraWrites from './JiraWrites';
import { connectErrorField, connectionView, countFigure, mappingId, type ConnectionView, PREVIEW_TICKET, preselectStatuses, renderBranch, renderSessionName, saveErrorField, serialSaves, type SettingsUpdate, templateProblem } from './jira-settings';
import './jira.css';

/** A refused save, pinned to the field the core named (`detail.field`). */
interface SaveError {
  field: string;
  message: string;
}

function isSuperseded(e: AppError): boolean {
  return (e.detail as { superseded?: unknown } | undefined)?.superseded === true;
}

const noStatusPicked = (s: JiraSettings, id: JiraConnectionId): boolean => {
  const o = optionsOf(s, id);
  return o.startStatus === null && o.handBackStatus === null;
};

type JqlCount = { kind: 'idle' } | { kind: 'counting' } | { kind: 'count'; total: number; truncated: boolean } | { kind: 'error'; message: string };

export default function JiraSettingsPage({ home }: { home: string }): JSX.Element {
  const settings = useJiraStore((s) => s.settings);
  // jira-multi-account FR-11: this page shows the first account until it handles several (MJ-6).
  const connection = useJiraStore(firstConnection);
  const connectionId = connection?.id ?? null;
  const known = useJiraStore((s) => s.connections !== null);
  const readError = useJiraStore((s) => s.readError);
  const projects = useStore((s) => s.projects);
  const cohorte = useJiraStore((s) => s.cohorte);
  const detections = useCohorteStore((s) => s.detections);
  const [cohorteError, setCohorteError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [testing, setTesting] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [jiraProjectList, setJiraProjectList] = useState<JiraProjectRef[] | null>(null);
  const [statuses, setStatuses] = useState<JiraStatusesData | null>(null);
  const [count, setCount] = useState<JqlCount>({ kind: 'idle' });
  const [now, setNow] = useState(() => Date.now());
  const [probed, setProbed] = useState(false);
  const countSeq = useRef(0);
  /** FR-11: set when a save adds the first mapping; the next statuses read applies the preselection. */
  const pendingPreselect = useRef(false);

  // Saves run one at a time, each on the latest stored settings — no edit overwrites another.
  const save = useMemo(
    () =>
      serialSaves<JiraSettings>(
        async (next) => {
          try {
            const r = await jiraSaveSettings(next);
            if (!r.ok) {
              setSaveError({ field: saveErrorField(r.error), message: r.error.message });
              // An account went meanwhile: show what is there now.
              if (r.error.code === 'JIRA_CONNECTION_NOT_FOUND') void hydrateJira();
              return null;
            }
            setSaveError(null);
            useJiraStore.getState().setSettings(r.data);
            return r.data;
          } catch {
            setSaveError({ field: 'page', message: 'Could not reach the core.' });
            return null;
          }
        },
        () => useJiraStore.getState().settings,
      ),
    [],
  );

  // jira-cohorte-bridge FR-21–FR-23: the bridge settings save one at a time on the latest copy.
  const saveCohorte = useMemo(
    () =>
      serialSaves<JiraCohorteSettings>(
        async (next) => {
          try {
            const r = await jiraSaveCohorteSettings(next);
            if (!r.ok) {
              setCohorteError(r.error.message);
              return null;
            }
            setCohorteError(null);
            useJiraStore.getState().setCohorte(r.data);
            return r.data;
          } catch {
            setCohorteError('Could not reach the core.');
            return null;
          }
        },
        () => useJiraStore.getState().cohorte,
      ),
    [],
  );

  useEffect(() => {
    void hydrateJira().finally(() => setProbed(true));
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const live = settings?.enabled === true && connection?.state === 'connected';
  const mapped = settings?.mappings.length ?? 0;

  // Turned off, `hydrateJira` leaves the connections out; the page still needs to know whose
  // options it edits. The core answers from its registry and asks Jira nothing (FR-11b).
  useEffect(() => {
    if (settings?.enabled !== false || known) return;
    void jiraStatus()
      .then((r) => r.ok && useJiraStore.getState().setConnections(r.data))
      .catch(() => {});
  }, [settings?.enabled, known]);

  // The Jira project names (table + "Map a Jira project") and the workflow status names (FR-11).
  useEffect(() => {
    if (!live || !connectionId) return;
    void jiraProjects(connectionId)
      .then((r) => r.ok && setJiraProjectList(r.data))
      .catch(() => {});
  }, [live, connectionId]);
  useEffect(() => {
    if (!live || !connectionId || mapped === 0) return;
    void loadStatuses(connectionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read when the mapped set changes
  }, [live, connectionId, settings?.mappings.map(mappingId).join(',')]);

  // jira-cohorte-bridge FR-21: the bridge settings (hydrateJira skips them while Jira is off).
  useEffect(() => {
    if (settings?.enabled !== true || useJiraStore.getState().cohorte) return;
    void jiraCohorteSettings()
      .then((r) => r.ok && useJiraStore.getState().setCohorte(r.data))
      .catch(() => {});
  }, [settings?.enabled]);

  // FR-21: is cohorte ≥ 4.2 in a mapped project? Ask once for each mapped root not yet detected.
  const roots = settings ? mappedRoots(settings.mappings, projects) : [];
  useEffect(() => {
    for (const root of roots) {
      if (useCohorteStore.getState().detections[root]) continue;
      void cohorteDetect({ startDir: root })
        .then((r) => {
          if (!r.ok) return;
          const store = useCohorteStore.getState();
          store.setDetection(root, r.data);
          if (r.data.state === 'detected' && r.data.root && !store.roots[r.data.root]) store.applyEvent({ type: 'detection', startDir: root, detection: r.data });
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run when the mapped roots change
  }, [roots.join('\n')]);
  const cohorteInfo = settings ? cohorteSection(settings.mappings, projects, detections) : null;
  const showCohorte = cohorteInfo !== null && cohorte !== null;

  // FR-12: the table's first-use preselection from the workflows' own names — SHOWN as a draft,
  // never saved by opening the page: the user saves it (Save, or editing a row on it), and the
  // mirror uses only saved names.
  const draftOf = useCallback((s: JiraCohorteSettings) => (statuses ? (preselectedSettings(s, statuses.byProject) ?? s) : s), [statuses]);

  // FR-9: the saved query's count, on open.
  useEffect(() => {
    if (live && mapped > 0 && settings) void dryRun(settings.jql);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per connection/mapping change
  }, [live, mapped > 0]);

  async function loadStatuses(id: JiraConnectionId): Promise<void> {
    try {
      const r = await jiraProjectStatuses(id);
      if (!r.ok) {
        // A superseded read leaves the flag for the newer one; anything else gives up on it.
        if (!isSuperseded(r.error)) pendingPreselect.current = false;
        return;
      }
      setStatuses(r.data);
      if (!pendingPreselect.current) return;
      pendingPreselect.current = false;
      const pre = preselectStatuses(r.data.byProject);
      if (pre.startStatus === null && pre.handBackStatus === null) return;
      // Still only when nothing was picked meanwhile — the user's choice always wins.
      await save((s) => (noStatusPicked(s, id) ? withOptions(s, id, pre) : s));
    } catch {
      /* the pickers fall back to the saved names */
    }
  }

  /** FR-9 dry run: count only, never cached. Resolves false when Jira refused the query. */
  async function dryRun(jql: string): Promise<boolean> {
    const seq = ++countSeq.current;
    setCount({ kind: 'counting' });
    try {
      const r = await jiraList({ jql, countOnly: true });
      if (seq !== countSeq.current) return true;
      if (r.ok) {
        setCount({ kind: 'count', total: r.data.total, truncated: r.data.truncated });
        return true;
      }
      if (r.error.code === 'JIRA_JQL_INVALID') {
        setCount({ kind: 'idle' });
        setSaveError({ field: 'jql', message: r.error.message });
        return false;
      }
      setCount({ kind: 'error', message: r.error.code === 'JIRA_NO_MAPPING' ? 'Map a project to count results' : 'Could not count results' });
      return true;
    } catch {
      if (seq === countSeq.current) setCount({ kind: 'error', message: 'Could not count results' });
      return true;
    }
  }

  /** FR-11: the save that adds the first mapping arms the one-time preselection. */
  async function saveMappings(update: SettingsUpdate): Promise<void> {
    const cur = useJiraStore.getState().settings;
    const arm = cur !== null && cur.mappings.length === 0 && connectionId !== null && noStatusPicked(cur, connectionId);
    if (arm) pendingPreselect.current = true;
    const saved = await save(update);
    if (!saved || saved.mappings.length === 0) pendingPreselect.current = false;
  }

  /** FR-22: the criteria source and the two statuses are the account's own. */
  function saveOptions(patch: Partial<Omit<JiraConnectionOptions, 'connectionId'>>): void {
    if (connectionId) void save((s) => withOptions(s, connectionId, patch));
  }

  async function test(): Promise<void> {
    setTesting(true);
    try {
      if (!connection) {
        await hydrateJira();
        return;
      }
      const r = await jiraTest(connection.id);
      if (r.ok) useJiraStore.getState().setConnection(r.data);
    } finally {
      setTesting(false);
    }
  }

  async function disconnect(): Promise<void> {
    if (!connection) return;
    try {
      const r = await jiraDisconnect(connection.id);
      if (r.ok) {
        useJiraStore.getState().setConnection(r.data);
        setReplacing(false);
      } else setSaveError({ field: 'page', message: r.error.message });
    } catch {
      setSaveError({ field: 'page', message: 'Could not reach the core.' });
    }
  }

  if (!settings) {
    return (
      <div className="jira-settings">
        <SettingsHeader crumbs={['App', 'Jira']} title="Jira" lede={readError?.message ?? 'Reading the Jira settings…'} />
      </div>
    );
  }

  const view: ConnectionView | null =
    connection || known || !settings.enabled
      ? connectionView(connection ?? { state: 'signed-out', checkedAt: now }, settings.enabled, now)
      : probed
        ? { tone: 'off', title: "Couldn't check the connection", detail: readError?.message ?? null, hint: 'Press Test to try again.' }
        : null;
  // Once it is known which account there is, so the form opens on its site and email.
  const askForToken = (known || probed) && connection?.state !== 'connected' && connection?.state !== 'checking';
  const site = settings.enabled && connection?.state === 'connected' ? connection.site : undefined;

  const options = optionsOf(settings, connectionId);

  return (
    <div className="jira-settings">
      <SettingsHeader crumbs={['App', 'Jira']} title="Jira" lede={site ?? 'Pick up a Jira ticket as the unit of work.'} ledeMono={!!site} />

      <section className="jira-settings__section" aria-label="Connection">
        <h2 className="jira-settings__eyebrow">Connection</h2>
        <div className="jira-conn">
          <Icon name="plug" size={16} className={`jira-conn__icon jira-conn__icon--${view?.tone ?? 'off'}`} />
          <div className="jira-conn__text">
            <span className="jira-conn__title">{view?.title ?? 'Checking the connection…'}</span>
            {view?.detail && <span className="jira-conn__detail">{view.detail}</span>}
            {view?.hint && <span className="jira-conn__hint">{view.hint}</span>}
          </div>
          {settings.enabled ? (
            <>
              <Button size="sm" variant="secondary" disabled={testing} onClick={() => void test()}>
                {testing ? 'Testing…' : 'Test'}
              </Button>
              {connection?.state === 'connected' && (
                <Button size="sm" variant="secondary" onClick={() => setReplacing((r) => !r)}>
                  Replace token
                </Button>
              )}
              {connection?.tokenSavedAt !== undefined && (
                <Button size="sm" variant="ghost" onClick={() => void disconnect()} title="Forget the saved API token">
                  Disconnect
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => void save((s) => ({ ...s, enabled: false }))} title="Turn Jira off in Francois">
                Turn off
              </Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => void save((s) => ({ ...s, enabled: true })).then(() => hydrateJira())}>
              Turn on
            </Button>
          )}
        </div>
        {settings.enabled && (askForToken || replacing) && (
          <ConnectForm key={replacing ? 'replace' : 'connect'} connection={connection} onDone={() => setReplacing(false)} />
        )}
        {saveError?.field === 'page' && <p className="jira-settings__error">{saveError.message}</p>}
      </section>

      <JiraMappings
        settings={settings}
        connectionId={connectionId}
        projects={projects}
        home={home}
        jiraProjects={jiraProjectList}
        canBrowse={live}
        error={saveError?.field === 'mappings' ? saveError.message : null}
        onSave={(update) => void saveMappings(update)}
      />

      {showCohorte && <JiraCohorte settings={cohorte} draftOf={draftOf} info={cohorteInfo} statuses={statuses} error={cohorteError} onSave={(update) => void saveCohorte(update)} />}

      <section className="jira-settings__section" aria-label='What "Pick up a ticket" lists'>
        <h2 className="jira-settings__eyebrow">What “Pick up a ticket” lists</h2>
        <p className="jira-settings__lede">One query, not a browser. At most 50 results, fetched when the picker opens — the list itself is never stored.</p>
        <JqlField
          key={settings.jql}
          saved={settings.jql}
          count={count}
          error={saveError?.field === 'jql' ? saveError.message : null}
          onCommit={async (jql) => {
            setSaveError(null);
            if (live && mapped > 0 && !(await dryRun(jql))) return;
            await save((s) => ({ ...s, jql }));
          }}
        />
      </section>

      <section className="jira-settings__section" aria-label="Branch and session names">
        <h2 className="jira-settings__eyebrow">Branch and session names</h2>
        <TemplateFields settings={settings} saveError={saveError} onSave={(update) => void save(update)} />
      </section>

      <section className="jira-settings__section" aria-label="Acceptance criteria">
        <h2 className="jira-settings__eyebrow">Acceptance criteria</h2>
        <p className="jira-settings__lede">{connectionId ? 'Where a ticket keeps its criteria: a section of the description, or a custom field.' : 'Connect an account to choose where its tickets keep their criteria.'}</p>
        <CriteriaField
          key={JSON.stringify([connectionId, options.criteriaSource])}
          source={options.criteriaSource}
          disabled={!connectionId}
          error={saveError?.field === 'criteriaSource' ? saveError.message : null}
          onSave={(criteriaSource) => saveOptions({ criteriaSource })}
        />
      </section>

      <JiraWrites
        settings={settings}
        options={connectionId ? options : null}
        statuses={statuses}
        error={saveError?.field === 'writes' ? saveError.message : null}
        cohorteNote={showCohorte && cohorte.enabled}
        onSave={(update) => void save(update)}
        onOptions={saveOptions}
      />

      <p className="jira-settings__footer">Edits save when you leave a field. Ticket text is sent to the model only for the sessions you start.</p>
    </div>
  );
}

/**
 * FR-6b: the token lives in this input only — cleared after every submit, never stored. Another
 * site or email replaces the account shown (jira-multi-account FR-11).
 */
function ConnectForm({ connection, onDone }: { connection: JiraConnection | null; onDone: () => void }): JSX.Element {
  const [site, setSite] = useState(connection?.site ?? '');
  const [email, setEmail] = useState(connection?.email ?? '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: 'site' | 'email' | 'token' | null; message: string } | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    const input: JiraConnectInput = { site: site.trim(), email: email.trim(), token: token.trim() };
    setToken('');
    try {
      const r = await connectReplacingFirst(input);
      if (r.ok) {
        setError(null);
        onDone();
      } else setError({ field: connectErrorField(r.error), message: r.error.message });
    } catch {
      setError({ field: null, message: 'Could not reach the core.' });
    } finally {
      setBusy(false);
    }
  }

  const cls = (f: 'site' | 'email' | 'token', mono = false) =>
    ['settings-input', mono ? 'settings-input--mono' : '', error?.field === f ? 'settings-input--error' : ''].filter(Boolean).join(' ');
  const hint = (f: 'site' | 'email' | 'token') => (error?.field === f ? <span className="jira-settings__error">{error.message}</span> : undefined);

  return (
    <form
      className="jira-connect"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <SettingsField label="Site" hint={hint('site')}>
        <input className={cls('site', true)} spellCheck={false} value={site} placeholder="acme.atlassian.net" onChange={(e) => setSite(e.target.value)} />
      </SettingsField>
      <SettingsField label="Email" hint={hint('email')}>
        <input className={cls('email')} type="email" spellCheck={false} value={email} placeholder="you@company.com" onChange={(e) => setEmail(e.target.value)} />
      </SettingsField>
      <SettingsField label="API token" hint={hint('token')}>
        <input className={cls('token', true)} type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
      </SettingsField>
      <p className="jira-settings__hint">Create an API token without scopes at id.atlassian.com/manage-profile/security/api-tokens</p>
      {error && error.field === null && <p className="jira-settings__error">{error.message}</p>}
      <div className="jira-connect__actions">
        <Button type="submit" size="sm" disabled={busy || !site.trim() || !email.trim() || !token.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </div>
    </form>
  );
}

function JqlField({
  saved,
  count,
  error,
  onCommit,
}: {
  saved: string;
  count: JqlCount;
  error: string | null;
  onCommit: (jql: string) => Promise<void>;
}): JSX.Element {
  const [draft, setDraft] = useState(saved);
  const figure =
    count.kind === 'counting'
      ? 'counting…'
      : count.kind === 'count'
        ? countFigure(count.total, count.truncated)
        : count.kind === 'error'
          ? count.message
          : null;
  return (
    <div className="jira-jql">
      <div className="jira-jql__box">
        <input
          className={error ? 'settings-input settings-input--mono jira-jql__input settings-input--error' : 'settings-input settings-input--mono jira-jql__input'}
          aria-label="JQL"
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft.trim() !== saved) void onCommit(draft.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        {figure && <span className="jira-jql__count">{figure}</span>}
      </div>
      {error && <p className="jira-settings__error">{error}</p>}
    </div>
  );
}

function TemplateFields({
  settings,
  saveError,
  onSave,
}: {
  settings: JiraSettings;
  saveError: SaveError | null;
  onSave: (update: SettingsUpdate) => void;
}): JSX.Element {
  const [branch, setBranch] = useState(settings.branchTemplate);
  const [name, setName] = useState(settings.sessionNameTemplate);
  useEffect(() => setBranch(settings.branchTemplate), [settings.branchTemplate]);
  useEffect(() => setName(settings.sessionNameTemplate), [settings.sessionNameTemplate]);

  const nameProblem = templateProblem(name, 'sessionName') ?? (saveError?.field === 'sessionNameTemplate' ? saveError.message : null);
  const branchProblem = templateProblem(branch, 'branch') ?? (saveError?.field === 'branchTemplate' ? saveError.message : null);
  // FR-10: the preview's session name feeds the branch's {slug}, as in the modal.
  const previewName = templateProblem(name, 'sessionName') ? renderSessionName(settings.sessionNameTemplate, PREVIEW_TICKET) : renderSessionName(name, PREVIEW_TICKET);

  return (
    <div className="jira-templates">
      <SettingsField
        label="Branch"
        hint={branchProblem ? <span className="jira-settings__error">{branchProblem}</span> : <span className="jira-preview">→ {renderBranch(branch, PREVIEW_TICKET, previewName)}</span>}
      >
        <input
          className="settings-input settings-input--mono"
          spellCheck={false}
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          onBlur={() => {
            if (branch.trim() !== settings.branchTemplate && !templateProblem(branch, 'branch')) onSave((s) => ({ ...s, branchTemplate: branch.trim() }));
          }}
        />
      </SettingsField>
      <SettingsField
        label="Session name"
        hint={nameProblem ? <span className="jira-settings__error">{nameProblem}</span> : <span className="jira-preview">→ {previewName}</span>}
      >
        <input
          className="settings-input settings-input--mono"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() !== settings.sessionNameTemplate && !templateProblem(name, 'sessionName'))
              onSave((s) => ({ ...s, sessionNameTemplate: name.trim() }));
          }}
        />
      </SettingsField>
      <p className="jira-settings__hint">
        <code>{'{key}'}</code> the issue key · <code>{'{type}'}</code> fix for a Bug, feat otherwise · <code>{'{slug}'}</code> the summary (in the
        branch: the session name), lowercased · <code>{'{summary}'}</code> session name only.
      </p>
    </div>
  );
}

/** Kept for an account, so `disabled` until there is one. */
function CriteriaField({
  source: src,
  disabled,
  error,
  onSave,
}: {
  source: CriteriaSource;
  disabled: boolean;
  error: string | null;
  onSave: (source: CriteriaSource) => void;
}): JSX.Element {
  const [kind, setKind] = useState(src.kind);
  const [value, setValue] = useState(src.kind === 'section' ? src.heading : src.fieldId);
  const commit = (k: typeof kind, v: string) => {
    const next = k === 'section' ? { kind: 'section' as const, heading: v.trim() } : { kind: 'field' as const, fieldId: v.trim() };
    if (JSON.stringify(next) !== JSON.stringify(src) && v.trim() !== '') onSave(next);
  };
  return (
    <div className="jira-criteria">
      <SettingsField label="Source">
        <SettingsSelect
          value={kind}
          disabled={disabled}
          onChange={(e) => {
            const k = e.target.value as typeof kind;
            setKind(k);
            setValue(k === src.kind ? (src.kind === 'section' ? src.heading : src.fieldId) : k === 'section' ? 'Acceptance criteria' : '');
          }}
        >
          <option value="section">A section of the description</option>
          <option value="field">A custom field</option>
        </SettingsSelect>
      </SettingsField>
      <SettingsField
        label={kind === 'section' ? 'Section heading' : 'Field id'}
        hint={error ? <span className="jira-settings__error">{error}</span> : kind === 'field' ? 'e.g. customfield_10042' : 'Matched case-insensitively; the list under it is read.'}
      >
        <input
          className={kind === 'field' ? 'settings-input settings-input--mono' : 'settings-input'}
          disabled={disabled}
          spellCheck={false}
          value={value}
          placeholder={kind === 'field' ? 'customfield_10042' : 'Acceptance criteria'}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => commit(kind, value)}
        />
      </SettingsField>
    </div>
  );
}
