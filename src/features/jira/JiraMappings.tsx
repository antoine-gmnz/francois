// Settings › Jira — PROJECTS ↔ REPOSITORIES (Figma 75 `465:55964`, 75g, 75i, 75j; jira-tickets
// FR-8, jira-multi-account FR-20, FR-37): one row per mapped Jira project, which opens on the query
// that lists its tickets, and **Map a Jira project**. The Account column is there with two accounts
// or more. The words and the rules are in jira-settings-queries.ts.

import { useEffect, useRef, useState } from 'react';
import type { JiraConnection, JiraConnectionId, JiraProjectMapping, JiraProjectRef, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { severalAccounts } from '../../lib/jira-connections';
import { abbreviate } from '../../lib/path';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { SettingsField, SettingsSelect } from '../../ui/Settings';
import { addMapping, isProjectKey, mappingId, mappingProblem, type SettingsUpdate } from './jira-settings';
import {
  accountChoices,
  countKey,
  fieldFigure,
  orderedMappings,
  pairProblem,
  projectsToOffer,
  queryCell,
  rowLine,
  type RowCommit,
  type RowCounts,
  type RowLine,
} from './jira-settings-queries';
import JqlField from './JqlField';
import RowMenu from './RowMenu';
import './jira-settings.css';

type Names = Readonly<Record<JiraConnectionId, readonly JiraProjectRef[]>>;

export interface JiraMappingsProps {
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  projects: ProjectMeta[];
  home: string;
  /** The Jira projects each account sees; none when not read — the key is typed then. */
  names: Names;
  counts: RowCounts;
  /** Where the last edit of each row's query stands, by `mappingId`. */
  commits: Readonly<Record<string, RowCommit | undefined>>;
  /** The one row open on its query. */
  open: string | null;
  onOpen: (id: string | null) => void;
  error: string | null;
  onSave: (update: SettingsUpdate) => void;
  onQuery: (m: JiraProjectMapping, draft: string) => void;
}

export default function JiraMappings({ settings, connections, projects, home, names, counts, commits, open, onOpen, error, onSave, onQuery }: JiraMappingsProps): JSX.Element {
  const [adding, setAdding] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const ids = projects.map((p) => p.id);
  const rows = orderedMappings(settings.mappings, connections);
  const showAccount = severalAccounts(connections) || rows.some((m) => !connections.some((c) => c.id === m.connectionId));

  /** Checks `op` against the table on screen, then saves it applied to the latest stored table. */
  const commit = (op: (ms: JiraProjectMapping[]) => JiraProjectMapping[], changed?: { next: JiraProjectMapping; others: JiraProjectMapping[] }): boolean => {
    const problem = (changed && pairProblem(changed.next, changed.others, connections, projects)) ?? mappingProblem(op(settings.mappings), ids);
    setLocalError(problem);
    if (!problem) onSave((s) => ({ ...s, mappings: op(s.mappings) }));
    return !problem;
  };
  const replace = (row: JiraProjectMapping, next: JiraProjectMapping) =>
    commit((ms) => ms.map((m) => (mappingId(m) === mappingId(row) ? next : m)), { next, others: settings.mappings.filter((m) => m !== row) });

  return (
    <section className="jira-settings__section" aria-label="Projects and repositories">
      <h2 className="jira-settings__eyebrow">Projects ↔ repositories</h2>
      <p className="jira-settings__lede">
        A ticket can only be picked up in a project it maps to. Each project lists at most 50 tickets, found by its own query or by the default one below.
      </p>
      <div className={showAccount ? 'jira-map jira-map--accounts' : 'jira-map'}>
        <div className="jira-map__row jira-map__row--head" aria-hidden="true">
          <span>Jira project</span>
          {showAccount && <span>Account</span>}
          <span>Francois project</span>
          <span>Base</span>
          <span>Query</span>
          <span />
        </div>
        {rows.map((m) => {
          const id = mappingId(m);
          const isOpen = open === id;
          const count = counts[countKey(m, settings.jql)];
          const last = commits[id];
          return (
            <MappingRow
              key={id}
              mapping={m}
              jiraName={names[m.connectionId ?? '']?.find((p) => p.key === m.jiraProjectKey)?.name}
              showAccount={showAccount}
              choices={accountChoices(m, connections)}
              projects={projects}
              home={home}
              defaultJql={settings.jql}
              cell={queryCell(m, settings.jql, last?.kind === 'checking' ? { [countKey(m, settings.jql)]: { kind: 'counting' } } : counts)}
              figure={m.connectionId === undefined ? 'not listed' : fieldFigure(count, last)}
              refused={last?.kind === 'refused'}
              line={rowLine(m, { defaultJql: settings.jql, count, connections, commit: last, open: isOpen })}
              open={isOpen}
              onToggle={() => onOpen(isOpen ? null : id)}
              onChange={(next) => replace(m, next)}
              onRemove={() => commit((ms) => ms.filter((x) => mappingId(x) !== id))}
              onQuery={(draft) => onQuery(m, draft)}
            />
          );
        })}
        {adding ? (
          <AddMapping
            settings={settings}
            connections={connections}
            names={names}
            projects={projects}
            onCancel={() => {
              setLocalError(null);
              setAdding(false);
            }}
            onAdd={(m) => {
              if (commit((ms) => addMapping(ms, m), { next: m, others: settings.mappings })) setAdding(false);
            }}
          />
        ) : (
          <button
            type="button"
            className="jira-add"
            disabled={projects.length === 0}
            title={projects.length === 0 ? 'Add a Francois project first' : undefined}
            onClick={() => {
              setLocalError(null);
              setAdding(true);
            }}
          >
            <Icon name="plus" size={12} />
            Map a Jira project
          </button>
        )}
      </div>
      {(localError ?? error) && <p className="jira-settings__error">{localError ?? error}</p>}
    </section>
  );
}

interface MappingRowProps {
  mapping: JiraProjectMapping;
  jiraName: string | undefined;
  showAccount: boolean;
  choices: JiraConnection[];
  projects: ProjectMeta[];
  home: string;
  defaultJql: string;
  cell: string;
  figure: string;
  refused: boolean;
  line: RowLine | null;
  open: boolean;
  onToggle: () => void;
  onChange: (next: JiraProjectMapping) => void;
  onRemove: () => void;
  onQuery: (draft: string) => void;
}

function MappingRow({ mapping, jiraName, showAccount, choices, projects, home, defaultJql, cell, figure, refused, line, open, onToggle, onChange, onRemove, onQuery }: MappingRowProps): JSX.Element {
  const key = mapping.jiraProjectKey;
  const ref = useRef<HTMLDivElement>(null);
  const [branch, setBranch] = useState(mapping.baseBranch ?? '');
  const project = projects.find((p) => p.id === mapping.projectId);
  const account = choices.find((c) => c.id === mapping.connectionId);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  return (
    <div ref={ref} className="jira-map__item" role="group" aria-label={account && showAccount ? `${key}, ${account.label}` : key}>
      <div
        className="jira-map__row"
        // The controls keep their own clicks; anywhere else on the row opens it.
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('button, select, input')) onToggle();
        }}
      >
        <button type="button" className="jira-map__jira" aria-expanded={open} title={`${open ? 'Close' : 'Open'} the query of ${key}`} onClick={onToggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} className="jira-map__chevron" />
          <span className="jira-key">{key}</span>
          {jiraName && <span className="jira-map__name">{jiraName}</span>}
        </button>
        {showAccount &&
          (account && choices.length < 2 ? (
            <span className="jira-map__account" title={`${account.label} · ${account.site}`}>
              {account.label}
            </span>
          ) : (
            <SettingsSelect
              className="jira-map__quiet jira-map__quiet--account"
              aria-label={`Account for ${key}`}
              value={account?.id ?? ''}
              onChange={(e) => onChange({ ...mapping, connectionId: e.target.value })}
            >
              {!account && <option value="">Choose an account</option>}
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </SettingsSelect>
          ))}
        <span className="jira-map__project" title={project && abbreviate(project.root, home)}>
          <SettingsSelect
            className="jira-map__quiet"
            aria-label={`Francois project for ${key}`}
            value={mapping.projectId}
            onChange={(e) => onChange({ ...mapping, projectId: e.target.value })}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SettingsSelect>
          {!showAccount && project && <span className="jira-map__root">{abbreviate(project.root, home)}</span>}
        </span>
        <input
          className="settings-input settings-input--mono jira-map__quiet"
          aria-label={`Base branch for ${key}`}
          spellCheck={false}
          placeholder="default"
          title={branch || 'The default branch of the repository'}
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          onBlur={() => {
            const b = branch.trim();
            if (b === (mapping.baseBranch ?? '')) return;
            const { baseBranch: _drop, ...rest } = mapping;
            onChange(b ? { ...rest, baseBranch: b } : rest);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <span className="jira-map__query">{cell}</span>
        <RowMenu
          label={`More actions for ${key}`}
          items={[
            { label: open ? 'Close the query' : 'Edit the query', onSelect: onToggle },
            { label: 'Unmap', danger: true, onSelect: onRemove },
          ]}
        />
      </div>
      {open ? (
        // Saved or given back, the query starts again from what is stored.
        <QueryEditor key={mapping.jql ?? defaultJql} mapping={mapping} defaultJql={defaultJql} figure={figure} refused={refused} line={line} onQuery={onQuery} />
      ) : (
        line && <p className={line.bad ? 'jira-map__note jira-settings__error' : 'jira-map__note jira-settings__lede'}>{line.text}</p>
      )}
    </div>
  );
}

function QueryEditor({ mapping, defaultJql, figure, refused, line, onQuery }: Pick<MappingRowProps, 'mapping' | 'defaultJql' | 'figure' | 'refused' | 'line' | 'onQuery'>): JSX.Element {
  const saved = mapping.jql ?? defaultJql;
  const [draft, setDraft] = useState(saved);
  const edited = draft.trim() !== saved;
  return (
    <div className="jira-query">
      <JqlField label={`Query of ${mapping.jiraProjectKey}`} value={draft} figure={figure} bad={refused && edited} onChange={setDraft} onCommit={() => onQuery(draft)} />
      <div className="jira-query__foot">
        {line && <p className={line.bad ? 'jira-settings__error' : 'jira-settings__lede'}>{line.text}</p>}
        {(mapping.jql !== undefined || edited) && (
          <Button
            size="sm"
            variant="ghost"
            // Keeps the field from committing the draft this very click drops.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDraft(defaultJql);
              onQuery('');
            }}
          >
            Use default query
          </Button>
        )}
      </div>
    </div>
  );
}

/** 75i: the account, then one of its projects, then the repository. */
function AddMapping({
  settings,
  connections,
  names,
  projects,
  onAdd,
  onCancel,
}: {
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  names: Names;
  projects: ProjectMeta[];
  onAdd: (m: JiraProjectMapping) => void;
  onCancel: () => void;
}): JSX.Element {
  const [accountId, setAccountId] = useState((connections.find((c) => c.state === 'connected') ?? connections[0])?.id ?? '');
  const [picked, setPicked] = useState('');
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const account = connections.find((c) => c.id === accountId);
  const seen = account?.state === 'connected' ? names[account.id] : undefined;
  const options = account && seen ? projectsToOffer(seen, settings.mappings, account, connections) : null;
  // Picked for another account, or typed before its projects were read: it may not be one of them.
  const key = options && !options.some((p) => p.key === picked) ? (options[0]?.key ?? '') : picked;
  return (
    <div
      className="jira-map__form"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onCancel();
      }}
    >
      {severalAccounts(connections) && (
        <SettingsField label="Account">
          <SettingsSelect
            value={accountId}
            autoFocus
            onChange={(e) => {
              setAccountId(e.target.value);
              setPicked('');
            }}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </SettingsSelect>
        </SettingsField>
      )}
      <SettingsField label="Jira project" hint={options ? undefined : 'Its projects could not be read: type a key.'}>
        {options ? (
          <SettingsSelect value={key} onChange={(e) => setPicked(e.target.value)}>
            {options.length === 0 && <option value="">Every project is mapped</option>}
            {options.map((p) => (
              <option key={p.key} value={p.key}>
                {p.key} · {p.name}
              </option>
            ))}
          </SettingsSelect>
        ) : (
          <input className="settings-input settings-input--mono" placeholder="ORB" spellCheck={false} value={picked} onChange={(e) => setPicked(e.target.value.toUpperCase())} />
        )}
      </SettingsField>
      <SettingsField label="Francois project">
        <SettingsSelect value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SettingsSelect>
      </SettingsField>
      <div className="jira-map__form-actions">
        <Button
          size="sm"
          disabled={!account || !isProjectKey(key) || projectId === ''}
          onClick={() => account && onAdd({ connectionId: account.id, jiraProjectKey: key, projectId })}
        >
          Map
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
