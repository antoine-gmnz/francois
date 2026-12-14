// Settings › Jira — what is set per account (jira-multi-account FR-22, FR-38): where its tickets
// keep their criteria, and the two statuses. With one account the criteria have their own section
// and the statuses sit beside the write they belong to, as they always did; with two or more, each
// account has a block that folds (Figma 75 `465:56065`).

import { useState } from 'react';
import type { CriteriaSource, JiraConnection, JiraConnectionId, JiraConnectionOptions, JiraSettings, JiraStatusesData } from '../../../contract/jira-tickets';
import { optionsOf } from '../../lib/jira-resolve';
import { Icon } from '../../ui/Icon';
import { SettingsField, SettingsSelect } from '../../ui/Settings';
import { statusOptions } from './jira-settings';
import { opensByDefault, settingsSummary } from './jira-settings-accounts';
import './jira-settings.css';

export type OptionsPatch = Partial<Omit<JiraConnectionOptions, 'connectionId'>>;

export interface JiraAccountSettingsProps {
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  /** Per account; none when not read: its pickers then offer the saved name only. */
  statuses: Readonly<Record<JiraConnectionId, JiraStatusesData>>;
  /** A refused criteria source, and whose it is. */
  error: { connectionId: JiraConnectionId | null; message: string } | null;
  onOptions: (id: JiraConnectionId, patch: OptionsPatch) => void;
}

export default function JiraAccountSettings({ settings, connections, statuses, error, onOptions }: JiraAccountSettingsProps): JSX.Element {
  const [toggled, setToggled] = useState<Readonly<Record<JiraConnectionId, boolean>>>({});
  // As they were when the page opened: picking the last missing status must not fold the block.
  const [initial] = useState(() => Object.fromEntries(connections.map((c, i) => [c.id, opensByDefault(settings, c, i)])));
  return (
    <section className="jira-settings__section" aria-label="Account settings">
      <h2 className="jira-settings__eyebrow">Account settings</h2>
      <p className="jira-settings__lede">Fields and statuses belong to a site, so each account keeps its own.</p>
      <div className="jira-options">
        {connections.map((c, i) => {
          const o = optionsOf(settings, c.id);
          const open = toggled[c.id] ?? initial[c.id] ?? opensByDefault(settings, c, i);
          const status = (field: 'startStatus' | 'handBackStatus', label: string) => (
            <SettingsField label={label}>
              <StatusSelect label={`${label}, for ${c.label}`} value={o[field]} statuses={statuses[c.id] ?? null} onChange={(v) => onOptions(c.id, { [field]: v })} />
            </SettingsField>
          );
          return (
            <div key={c.id} className="jira-options__account">
              <button type="button" className="jira-options__head" aria-expanded={open} onClick={() => setToggled((t) => ({ ...t, [c.id]: !open }))}>
                <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} className="jira-options__chevron" />
                <span className="jira-account__name">{c.label}</span>
                <span className="jira-account__site">{c.site}</span>
                {!open && <span className="jira-options__summary">{settingsSummary(o, c)}</span>}
              </button>
              {open && (
                <div className="jira-options__body">
                  <CriteriaField
                    key={JSON.stringify(o.criteriaSource)}
                    sourceLabel="Acceptance criteria come from"
                    source={o.criteriaSource}
                    error={error?.connectionId === c.id ? error.message : null}
                    onSave={(criteriaSource) => onOptions(c.id, { criteriaSource })}
                  />
                  <div className="jira-criteria">
                    {status('startStatus', 'Start work moves the ticket to')}
                    {status('handBackStatus', 'Hand back moves the ticket to')}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** jira-tickets FR-11: a status is picked from the names seen in the workflows, never guessed. */
export function StatusSelect({
  label,
  value,
  statuses,
  className = '',
  onChange,
}: {
  label: string;
  value: string | null;
  statuses: JiraStatusesData | null;
  className?: string;
  onChange: (status: string | null) => void;
}): JSX.Element {
  const options = statuses ? statusOptions(statuses.byProject) : [];
  if (value && !options.some((o) => o.name === value)) options.unshift({ name: value, missingIn: [] });
  return (
    <SettingsSelect className={value === null ? `${className} settings-input--unset`.trim() : className} aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">pick a status</option>
      {options.map((o) => (
        <option key={o.name} value={o.name}>
          {o.missingIn.length ? `${o.name} — not seen in ${o.missingIn.join(', ')}` : o.name}
        </option>
      ))}
    </SettingsSelect>
  );
}

export function CriteriaField({
  sourceLabel = 'Source',
  source: src,
  error,
  onSave,
}: {
  sourceLabel?: string;
  source: CriteriaSource;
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
      <SettingsField label={sourceLabel}>
        <SettingsSelect
          value={kind}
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
