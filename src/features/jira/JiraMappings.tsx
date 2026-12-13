// jira-tickets FR-8 (JI-3) — Settings › Jira · PROJECTS ↔ REPOSITORIES (Figma 66): the table
// Jira project · Francois project + root · base branch · remove, and **Map a Jira project**.
// One Jira project maps to one Francois project; a Francois project may take several.

import { useState } from 'react';
import type { JiraConnectionId, JiraProjectMapping, JiraProjectRef, JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { abbreviate } from '../../lib/path';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { SettingsSelect } from '../../ui/Settings';
import { addMapping, isProjectKey, mappingId, mappingProblem, type SettingsUpdate, unmappedProjects } from './jira-settings';

export interface JiraMappingsProps {
  settings: JiraSettings;
  /** The account a new mapping is read with; null before the first one, which then gets it. */
  connectionId: JiraConnectionId | null;
  projects: ProjectMeta[];
  home: string;
  /** The projects the token can see; null when not read (signed out, off, failed) — the key is typed then. */
  jiraProjects: JiraProjectRef[] | null;
  canBrowse: boolean;
  error: string | null;
  onSave: (update: SettingsUpdate) => void;
}

export default function JiraMappings({ settings, connectionId, projects, home, jiraProjects, canBrowse, error, onSave }: JiraMappingsProps): JSX.Element {
  const [adding, setAdding] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const ids = projects.map((p) => p.id);

  /** Checks `op` against the table on screen, then saves it applied to the latest stored table. */
  const commit = (op: (ms: JiraProjectMapping[]) => JiraProjectMapping[]) => {
    const problem = mappingProblem(op(settings.mappings), ids);
    setLocalError(problem);
    if (!problem) onSave((s) => ({ ...s, mappings: op(s.mappings) }));
  };
  const replace = (row: JiraProjectMapping, next: JiraProjectMapping) => commit((ms) => ms.map((m) => (mappingId(m) === mappingId(row) ? next : m)));
  const nameOf = (key: string) => jiraProjects?.find((p) => p.key === key)?.name;

  return (
    <section className="jira-settings__section" aria-label="Projects and repositories">
      <h2 className="jira-settings__eyebrow">Projects ↔ repositories</h2>
      <p className="jira-settings__lede">A ticket can only be picked up in a project it maps to. Unmapped projects never appear in the picker.</p>
      <div className="jira-map" role="table" aria-label="Jira project mappings">
        <div className="jira-map__row jira-map__row--head" role="row">
          <span role="columnheader">Jira project</span>
          <span role="columnheader">Francois project</span>
          <span role="columnheader">Base branch</span>
          <span role="columnheader" aria-label="Actions" />
        </div>
        {settings.mappings.map((m) => (
          <MappingRow
            key={mappingId(m)}
            mapping={m}
            jiraName={nameOf(m.jiraProjectKey)}
            projects={projects}
            home={home}
            onChange={(next) => replace(m, next)}
            onRemove={() => commit((ms) => ms.filter((x) => mappingId(x) !== mappingId(m)))}
          />
        ))}
        {adding ? (
          <AddMapping
            options={jiraProjects ? unmappedProjects(jiraProjects, settings.mappings) : null}
            projects={projects}
            onCancel={() => setAdding(false)}
            onAdd={(added) => {
              const m = connectionId ? { ...added, connectionId } : added;
              if (addMapping(settings.mappings, m) === settings.mappings) {
                setLocalError(`${m.jiraProjectKey} is already mapped — a Jira project maps to one Francois project.`);
                return;
              }
              setAdding(false);
              commit((ms) => addMapping(ms, m));
            }}
          />
        ) : (
          <button
            type="button"
            className="jira-map__add"
            disabled={projects.length === 0}
            title={projects.length === 0 ? 'Add a Francois project first' : undefined}
            onClick={() => {
              setLocalError(null);
              setAdding(true);
            }}
          >
            <Icon name="plus" size={14} />
            Map a Jira project
          </button>
        )}
      </div>
      {!canBrowse && settings.mappings.length === 0 && (
        <p className="jira-settings__hint">Connect to pick from your Jira projects; until then, type a project key.</p>
      )}
      {(localError ?? error) && <p className="jira-settings__error">{localError ?? error}</p>}
    </section>
  );
}

function MappingRow({
  mapping,
  jiraName,
  projects,
  home,
  onChange,
  onRemove,
}: {
  mapping: JiraProjectMapping;
  jiraName: string | undefined;
  projects: ProjectMeta[];
  home: string;
  onChange: (next: JiraProjectMapping) => void;
  onRemove: () => void;
}): JSX.Element {
  const [branch, setBranch] = useState(mapping.baseBranch ?? '');
  const project = projects.find((p) => p.id === mapping.projectId);
  return (
    <div className="jira-map__row" role="row">
      <span className="jira-map__jira" role="cell">
        <span className="jira-key">{mapping.jiraProjectKey}</span>
        {jiraName && <span className="jira-map__name">{jiraName}</span>}
      </span>
      <span className="jira-map__project" role="cell">
        <SettingsSelect
          className="jira-map__select"
          aria-label={`Francois project for ${mapping.jiraProjectKey}`}
          value={mapping.projectId}
          onChange={(e) => onChange({ ...mapping, projectId: e.target.value })}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SettingsSelect>
        {project && <span className="jira-map__root">{abbreviate(project.root, home)}</span>}
      </span>
      <span role="cell">
        <input
          className="settings-input settings-input--mono jira-map__branch"
          aria-label={`Base branch for ${mapping.jiraProjectKey}`}
          spellCheck={false}
          placeholder="default branch"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          onBlur={() => {
            const b = branch.trim();
            if (b !== (mapping.baseBranch ?? '')) {
              const { baseBranch: _drop, ...rest } = mapping;
              onChange(b ? { ...rest, baseBranch: b } : rest);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </span>
      <span className="jira-map__actions" role="cell">
        <IconButton size={24} title={`Unmap ${mapping.jiraProjectKey}`} onClick={onRemove}>
          <Icon name="x" size={14} />
        </IconButton>
      </span>
    </div>
  );
}

function AddMapping({
  options,
  projects,
  onAdd,
  onCancel,
}: {
  options: JiraProjectRef[] | null;
  projects: ProjectMeta[];
  onAdd: (m: JiraProjectMapping) => void;
  onCancel: () => void;
}): JSX.Element {
  const [key, setKey] = useState(options?.[0]?.key ?? '');
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const valid = isProjectKey(key) && projectId !== '';
  return (
    <div className="jira-map__row jira-map__row--add" role="row">
      <span role="cell">
        {options ? (
          <SettingsSelect aria-label="Jira project" value={key} onChange={(e) => setKey(e.target.value)}>
            {options.length === 0 && <option value="">Every project is mapped</option>}
            {options.map((p) => (
              <option key={p.key} value={p.key}>
                {p.key} · {p.name}
              </option>
            ))}
          </SettingsSelect>
        ) : (
          <input
            className="settings-input settings-input--mono"
            aria-label="Jira project key"
            placeholder="ORB"
            spellCheck={false}
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value.toUpperCase())}
          />
        )}
      </span>
      <span role="cell">
        <SettingsSelect aria-label="Francois project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SettingsSelect>
      </span>
      <span className="jira-map__add-actions" role="cell">
        <Button size="sm" variant="secondary" disabled={!valid} onClick={() => onAdd({ jiraProjectKey: key, projectId })}>
          Map
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </div>
  );
}
