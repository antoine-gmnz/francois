// Settings › App › Jira — jira-tickets FR-6–FR-12 (JI-3) and jira-multi-account FR-36–FR-40 (MJ-6,
// FRAN-99). Figma 75 `465:55706` (several accounts), 75b `465:56169` (one), 75c `468:57348` (none),
// light twins from `468:57698`. In order: the accounts, Projects ↔ repositories, With cohorte when a
// mapped project has a supported cohorte (jira-cohorte-bridge FR-21–FR-23), each account's settings, the
// default query, branch and session names, what Francois may write.
//
// Every edit saves when its field is left (`jira_saveSettings`); the core re-validates and returns
// what it saved, which becomes the page's state. With one account its name shows nowhere, and its
// criteria and statuses sit where they always did.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppError } from '../../../contract/common';
import type { JiraCohorteSettings } from '../../../contract/jira-cohorte-bridge';
import type { JiraConnectionId, JiraListInput, JiraProjectMapping, JiraSettings, JiraStatusesData } from '../../../contract/jira-tickets';
import { cohorteDetect, jiraCohorteSettings, jiraList, jiraProjectStatuses, jiraSaveCohorteSettings, jiraSaveSettings, jiraStatus } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { severalAccounts } from '../../lib/jira-connections';
import { optionsOf, withOptions } from '../../lib/jira-resolve';
import { hydrateJira, loadJiraProjects, useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { SettingsField, SettingsHeader } from '../../ui/Settings';
import { cohorteSection, mappedRoots } from './cohorte-settings';
import JiraAccounts, { type AccountPanel } from './JiraAccounts';
import JiraAccountSettings, { CriteriaField, type OptionsPatch } from './JiraAccountSettings';
import JiraCohorte from './JiraCohorte';
import JiraMappings from './JiraMappings';
import JiraWrites from './JiraWrites';
import JqlField from './JqlField';
import { mappingId, PREVIEW_TICKET, preselectStatuses, renderBranch, renderSessionName, saveErrorField, serialSaves, type SettingsUpdate, templateProblem } from './jira-settings';
import { accountsLine } from './jira-settings-accounts';
import { commitDefaultQuery, commitRowQuery, countKey, countsToAsk, defaultCount, jiraSaid, movedRow, withAnswer, withCounting, withoutCounting, withRowQuery, type RowCommit, type RowCounts } from './jira-settings-queries';
import { useJiraSettingsTarget } from './settings-request';
import './jira.css';
import './jira-settings.css';

/** A refused save, pinned to the field the core named (`detail.field`), and to its account. */
interface SaveError {
  field: string;
  connectionId: JiraConnectionId | null;
  message: string;
}

const UNREACHABLE: AppError = { code: 'INTERNAL', message: 'Could not reach the core.' };

function isSuperseded(e: AppError): boolean {
  return (e.detail as { superseded?: unknown } | undefined)?.superseded === true;
}

const noStatusPicked = (s: JiraSettings, id: JiraConnectionId): boolean => {
  const o = optionsOf(s, id);
  return o.startStatus === null && o.handBackStatus === null;
};

const isMapped = (s: JiraSettings, id: JiraConnectionId): boolean => s.mappings.some((m) => m.connectionId === id);

const askList = (input: JiraListInput) => jiraList(input).catch(() => ({ ok: false as const, error: UNREACHABLE }));

export default function JiraSettingsPage({ home }: { home: string }): JSX.Element {
  const settings = useJiraStore((s) => s.settings);
  const connections = useJiraStore((s) => s.connections);
  const readError = useJiraStore((s) => s.readError);
  const names = useJiraStore((s) => s.jiraProjects);
  const projects = useStore((s) => s.projects);
  const cohorte = useJiraStore((s) => s.cohorte);
  const detections = useCohorteStore((s) => s.detections);
  const target = useJiraSettingsTarget((s) => s.target);
  const [cohorteError, setCohorteError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [panel, setPanel] = useState<AccountPanel | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Readonly<Record<JiraConnectionId, JiraStatusesData>>>({});
  const [counts, setCounts] = useState<RowCounts>({});
  const [commits, setCommits] = useState<Readonly<Record<string, RowCommit | undefined>>>({});
  const [defaultCommit, setDefaultCommit] = useState<RowCommit | undefined>();
  const [now, setNow] = useState(() => Date.now());
  const [probed, setProbed] = useState(false);
  /** The counts as they are now, for answers that come between two renders. */
  const heldCounts = useRef<RowCounts>({});
  /** The last commit of each query: an older one that answers late is dropped. */
  const commitSeq = useRef<Record<string, number>>({});
  const lastRefusal = useRef<AppError | null>(null);
  /** FR-11: the accounts a save gave their first mapping; the next statuses read preselects theirs. */
  const pendingPreselect = useRef(new Set<JiraConnectionId>());
  const statusesAsked = useRef<Record<JiraConnectionId, string>>({});

  // Saves run one at a time, each on the latest stored settings — no edit overwrites another.
  const save = useMemo(
    () =>
      serialSaves<JiraSettings>(
        async (next) => {
          const r = await jiraSaveSettings(next).catch(() => ({ ok: false as const, error: UNREACHABLE }));
          if (!r.ok) {
            lastRefusal.current = r.error;
            const of = (r.error.detail as { connectionId?: unknown } | undefined)?.connectionId;
            setSaveError({ field: r.error === UNREACHABLE ? 'page' : saveErrorField(r.error), connectionId: typeof of === 'string' ? of : null, message: r.error.message });
            // An account went meanwhile: show what is there now.
            if (r.error.code === 'JIRA_CONNECTION_NOT_FOUND') void hydrateJira();
            return null;
          }
          setSaveError(null);
          useJiraStore.getState().setSettings(r.data);
          return r.data;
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

  const enabled = settings?.enabled === true;
  const known = connections !== null;
  const live = useMemo(() => (enabled ? (connections ?? []).filter((c) => c.state === 'connected') : []), [enabled, connections]);
  const liveIds = live.map((c) => c.id).join(',');

  // Turned off, `hydrateJira` leaves the connections out; the page still needs to know whose
  // options it edits. The core answers from its registry and asks Jira nothing (FR-11b).
  useEffect(() => {
    if (settings?.enabled !== false || known) return;
    void jiraStatus()
      .then((r) => r.ok && useJiraStore.getState().setConnections(r.data))
      .catch(() => {});
  }, [settings?.enabled, known]);

  // The Jira project names (table + "Map a Jira project"), each read with its own account.
  useEffect(() => {
    for (const c of live) void loadJiraProjects(c.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each account that connects
  }, [liveIds]);

  // FR-23: the status names of the projects mapped with each account, read again when those change.
  const mappedWith = live.map((c) => `${c.id}:${(settings?.mappings ?? []).filter((m) => m.connectionId === c.id).map((m) => m.jiraProjectKey).join(',')}`).join(' ');
  useEffect(() => {
    for (const c of live) {
      const keys = (settings?.mappings ?? []).filter((m) => m.connectionId === c.id).map((m) => m.jiraProjectKey).join(',');
      if (keys === '' || statusesAsked.current[c.id] === keys) continue;
      statusesAsked.current[c.id] = keys;
      void loadStatuses(c.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `mappedWith` is what it reads
  }, [mappedWith]);

  // jira-cohorte-bridge FR-21: the bridge settings (hydrateJira skips them while Jira is off).
  useEffect(() => {
    if (!enabled || useJiraStore.getState().cohorte) return;
    void jiraCohorteSettings()
      .then((r) => r.ok && useJiraStore.getState().setCohorte(r.data))
      .catch(() => {});
  }, [enabled]);

  // FR-21: is a supported cohorte in a mapped project? Ask once for each mapped root not yet detected.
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

  function updateCounts(change: (c: RowCounts) => RowCounts): void {
    heldCounts.current = change(heldCounts.current);
    setCounts(heldCounts.current);
  }

  function askCounts(mappings: readonly JiraProjectMapping[], jql: string): void {
    for (const { input, rows } of countsToAsk(mappings, jql, live, heldCounts.current)) {
      updateCounts((c) => withCounting(c, rows, jql));
      void askList(input).then((r) => updateCounts((c) => withAnswer(c, rows, jql, r)));
    }
  }

  // FR-37: how many tickets each row lists, when the page opens, when an account connects, and
  // when a query or a mapping changed elsewhere than in its field (which counts by itself).
  const rowsKey = (settings?.mappings ?? []).map((m) => countKey(m, settings!.jql)).join('\n');
  useEffect(() => {
    if (!settings) return;
    askCounts(settings.mappings, settings.jql);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the two keys are what it reads
  }, [liveIds, rowsKey]);

  // New task › Reconnect / Edit in Settings: open that account's form, or that project's query.
  useEffect(() => {
    if (!target || !settings || !connections) return;
    useJiraSettingsTarget.setState({ target: null });
    if (target.kind === 'reconnect') setPanel({ kind: 'token', id: target.connectionId });
    else if (target.jiraProjectKey) toggleRow(mappingId({ connectionId: target.connectionId, jiraProjectKey: target.jiraProjectKey, projectId: '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- taken once, when the page can show it
  }, [target, settings, connections]);

  async function loadStatuses(id: JiraConnectionId): Promise<void> {
    const r = await jiraProjectStatuses(id).catch(() => null);
    if (!r?.ok) {
      // A superseded read leaves the flag for the newer one; anything else gives up on it.
      if (!r || !isSuperseded(r.error)) {
        pendingPreselect.current.delete(id);
        delete statusesAsked.current[id];
      }
      return;
    }
    setStatuses((s) => ({ ...s, [id]: r.data }));
    if (!pendingPreselect.current.delete(id)) return;
    const pre = preselectStatuses(r.data.byProject);
    if (pre.startStatus === null && pre.handBackStatus === null) return;
    // Still only when nothing was picked meanwhile — the user's choice always wins.
    await save((s) => (noStatusPicked(s, id) ? withOptions(s, id, pre) : s));
  }

  /** FR-11: the save that gives an account its first mapping arms its one-time preselection. */
  async function saveMappings(update: SettingsUpdate): Promise<void> {
    const cur = useJiraStore.getState().settings;
    const next = cur && update(cur);
    const armed = cur && next ? (connections ?? []).map((c) => c.id).filter((id) => !isMapped(cur, id) && isMapped(next, id) && noStatusPicked(cur, id)) : [];
    for (const id of armed) pendingPreselect.current.add(id);
    if (!(await save(update))) for (const id of armed) pendingPreselect.current.delete(id);
  }

  const saveOptions = (id: JiraConnectionId, patch: OptionsPatch): void => void save((s) => withOptions(s, id, patch));

  /** Opening a row counts again: what it lists may have changed since the page opened. */
  function toggleRow(id: string | null): void {
    setOpenRow(id);
    // Reopened, a row shows the saved query: a draft Jira refused is gone, and so is what it said.
    setCommits((all) => Object.fromEntries(Object.entries(all).filter(([, c]) => c?.kind !== 'refused')));
    const s = useJiraStore.getState().settings;
    const m = s?.mappings.find((x) => mappingId(x) === id);
    if (!s || !m || !live.some((c) => c.id === m.connectionId)) return;
    void askList({ connectionId: m.connectionId, jiraProjectKey: m.jiraProjectKey, countOnly: true }).then((r) => updateCounts((c) => withAnswer(c, [m], s.jql, r)));
  }

  /** The saved queries of `rows` are still the ones that run: their figures, when a check took their place. */
  function recount(rows: readonly JiraProjectMapping[]): void {
    const jql = useJiraStore.getState().settings?.jql;
    if (jql === undefined) return;
    updateCounts((c) => withoutCounting(c, rows, jql));
    askCounts(rows, jql);
  }

  /** True while no newer commit of `id` was made. */
  function commitOf(id: string): () => boolean {
    const n = (commitSeq.current[id] ?? 0) + 1;
    commitSeq.current[id] = n;
    return () => commitSeq.current[id] === n;
  }

  /** FR-37: one row's query, checked with its own account, then saved. */
  async function commitRow(m: JiraProjectMapping, draft: string): Promise<void> {
    const s = useJiraStore.getState().settings;
    if (!s) return;
    const id = mappingId(m);
    const current = commitOf(id);
    const say = (c: RowCommit | undefined) => current() && setCommits((all) => ({ ...all, [id]: c }));
    say({ kind: 'checking' });
    lastRefusal.current = null;
    const result = await commitRowQuery({
      mapping: m,
      draft,
      defaultJql: s.jql,
      connected: live.some((c) => c.id === m.connectionId),
      stale: () => !current(),
      ask: async (input) => {
        const r = await askList(input);
        updateCounts((c) => withAnswer(c, [{ ...m, jql: input.jql }], s.jql, r));
        return r;
      },
      save: async (jql) => {
        let there = true;
        const saved = await save((latest) => {
          const next = withRowQuery(latest, m, jql);
          there = next !== null;
          return next ?? latest;
        });
        return there ? saved : 'gone';
      },
    });
    if (result.kind === 'refused') recount([m]);
    if (result.kind === 'gone') {
      say(undefined);
      // Its account was changed meanwhile: what was typed is for the row as it is now.
      const now = useJiraStore.getState().settings;
      const moved = now && movedRow(now, m);
      if (moved) await commitRow(moved, draft);
      return;
    }
    const refusal = result.kind === 'failed' ? (lastRefusal.current as AppError | null) : null;
    if (refusal?.code === 'JIRA_JQL_INVALID') {
      setSaveError(null); // said under the field instead
      say({ kind: 'refused', message: jiraSaid(refusal) });
    } else say(result.kind === 'refused' || result.kind === 'unchecked' ? result : undefined);
  }

  /** FR-37: the default query, checked with every account that uses it. */
  async function commitDefault(draft: string): Promise<void> {
    const s = useJiraStore.getState().settings;
    const jql = draft.trim();
    if (!s) return;
    const current = commitOf('default');
    if (jql === s.jql) return setDefaultCommit(undefined);
    const users = s.mappings.filter((m) => m.jql === undefined && live.some((c) => c.id === m.connectionId));
    setDefaultCommit({ kind: 'checking' });
    setSaveError(null);
    const result = await commitDefaultQuery({
      jql,
      asks: users.length > 0,
      stale: () => !current(),
      ask: async (input) => {
        const r = await askList(input);
        updateCounts((c) => withAnswer(c, users, jql, r));
        return r;
      },
      save: () => save((latest) => ({ ...latest, jql })),
    });
    if (result.kind === 'refused') recount(users);
    if (current()) setDefaultCommit(result.kind === 'refused' ? result : undefined);
  }

  if (!settings) {
    return (
      <div className="jira-settings">
        <SettingsHeader crumbs={['App', 'Jira']} title="Jira" lede={readError?.message ?? 'Reading the Jira settings…'} />
      </div>
    );
  }

  const several = severalAccounts(connections);
  const only = connections?.length === 1 ? connections[0] : null;
  const site = enabled && only?.state === 'connected' ? only.site : undefined;
  const options = only && optionsOf(settings, only.id);
  const errorAt = (field: string) => (saveError?.field === field ? saveError.message : null);
  const queryError = defaultCommit?.kind === 'refused' ? defaultCommit.message : errorAt('jql');

  return (
    <div className="jira-settings">
      <SettingsHeader
        crumbs={['App', 'Jira']}
        title="Jira"
        lede={several ? accountsLine(connections!) : (site ?? 'Pick up a Jira ticket as the unit of work.')}
        ledeMono={!!site}
        action={
          enabled && (
            <Button size="sm" variant="ghost" onClick={() => void save((s) => ({ ...s, enabled: false }))} title="Turn Jira off in Francois">
              Turn off
            </Button>
          )
        }
      />

      {!enabled && (
        <PageCard
          title="Jira is turned off in Francois"
          detail="Mappings, options and the saved tokens are kept. Nothing is read from or written to Jira."
          action="Turn on"
          onAction={() => void save((s) => ({ ...s, enabled: true })).then(() => hydrateJira())}
        />
      )}
      {enabled && connections && <JiraAccounts settings={settings} connections={connections} projects={projects} now={now} panel={panel} onPanel={setPanel} />}
      {enabled &&
        !connections &&
        (probed ? (
          <PageCard title="Couldn't read the Jira accounts" detail={readError?.message ?? 'Try again.'} action="Retry" onAction={() => void hydrateJira()} />
        ) : (
          <PageCard title="Checking the connection…" />
        ))}
      {errorAt('page') && <p className="jira-settings__error">{errorAt('page')}</p>}

      {connections && connections.length > 0 && (
        <>
          <JiraMappings
            settings={settings}
            connections={connections}
            projects={projects}
            home={home}
            names={names}
            counts={counts}
            commits={commits}
            open={openRow}
            onOpen={toggleRow}
            error={errorAt('mappings')}
            onSave={(update) => void saveMappings(update)}
            onQuery={(m, draft) => void commitRow(m, draft)}
          />

          {showCohorte && (
            <JiraCohorte settings={cohorte} info={cohorteInfo} statuses={statuses} error={cohorteError} onSave={(update) => void saveCohorte(update)} />
          )}

          {only && options ? (
            <section className="jira-settings__section" aria-label="Acceptance criteria">
              <h2 className="jira-settings__eyebrow">Acceptance criteria</h2>
              <p className="jira-settings__lede">Where a ticket keeps its criteria: a section of the description, or a custom field.</p>
              <CriteriaField
                key={JSON.stringify([only.id, options.criteriaSource])}
                source={options.criteriaSource}
                error={errorAt('criteriaSource')}
                onSave={(criteriaSource) => saveOptions(only.id, { criteriaSource })}
              />
            </section>
          ) : (
            <JiraAccountSettings
              settings={settings}
              connections={connections}
              statuses={statuses}
              error={saveError?.field === 'criteriaSource' ? saveError : null}
              onOptions={saveOptions}
            />
          )}

          <section className="jira-settings__section" aria-label="Default query">
            <h2 className="jira-settings__eyebrow">Default query</h2>
            <p className="jira-settings__lede">
              What “Pick up a ticket” lists for a project without its own query. Fetched when the picker opens — the list itself is never stored.
            </p>
            <DefaultQuery
              key={settings.jql}
              saved={settings.jql}
              figure={defaultCommit?.kind === 'checking' ? 'counting…' : queryError ? 'not saved' : defaultCount(settings.mappings, settings.jql, counts)}
              bad={queryError !== null}
              onCommit={(jql) => void commitDefault(jql)}
            />
            {queryError && <p className="jira-settings__error">{queryError}</p>}
          </section>
        </>
      )}

      <section className="jira-settings__section" aria-label="Branch and session names">
        <h2 className="jira-settings__eyebrow">Branch and session names</h2>
        <TemplateFields settings={settings} saveError={saveError} onSave={(update) => void save(update)} />
      </section>

      {connections && connections.length > 0 && (
        <JiraWrites
          settings={settings}
          connections={connections}
          statuses={only ? (statuses[only.id] ?? null) : null}
          error={errorAt('writes')}
          cohorteNote={showCohorte && cohorte.enabled}
          onSave={(update) => void save(update)}
          onOptions={(patch) => only && saveOptions(only.id, patch)}
        />
      )}

      <p className="jira-settings__footer">Edits save when you leave a field. Ticket text is sent to the model only for the sessions you start.</p>
    </div>
  );
}

/** What stands in for the accounts: Jira turned off, or not read yet. */
function PageCard({ title, detail, action, onAction }: { title: string; detail?: string; action?: string; onAction?: () => void }): JSX.Element {
  return (
    <div className="jira-accounts">
      <div className="jira-account">
        <Icon name="plug" size={16} className="jira-account__plug" />
        <div className="jira-account__text">
          <span className="jira-account__name">{title}</span>
          {detail && <span className="jira-account__detail">{detail}</span>}
        </div>
        {action && (
          <Button size="sm" onClick={onAction}>
            {action}
          </Button>
        )}
      </div>
    </div>
  );
}

function DefaultQuery({ saved, figure, bad, onCommit }: { saved: string; figure: string | null; bad: boolean; onCommit: (jql: string) => void }): JSX.Element {
  const [draft, setDraft] = useState(saved);
  return <JqlField label="Default query" value={draft} figure={figure} bad={bad} onChange={setDraft} onCommit={() => onCommit(draft)} />;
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
