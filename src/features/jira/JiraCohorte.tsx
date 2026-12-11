// jira-cohorte-bridge FR-21–FR-23 (JI-12, FRAN-39) — Settings › Jira · WITH COHORTE (Figma 70
// `349:34913`, light L70 `349:35867`): the bridge switch in the header, the intro, the stage →
// status table (cohorte stages mono · a status dropdown fed by the mapped workflows' own names ·
// also posts), the footer line and the four switches. Rendered only when a mapped project has
// cohorte detected (the page decides). Every edit saves at once (`jira_saveCohorteSettings`); a
// never-saved table shows its preselection as a draft that only Save or a row edit persists (FR-12);
// the mirror (JI-10) reads the saved table at the next stage change, so nothing past is rewritten.

import type { JiraCohorteSettings, StageGroup } from '../../../contract/jira-cohorte-bridge';
import type { JiraStatusesData } from '../../../contract/jira-tickets';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { SettingsSelect } from '../../ui/Settings';
import { Switch } from '../../ui/Switch';
import { type CohorteSectionInfo, saveTable, setCp1Plan, setStagePost, setStageStatus, STAGE_ROWS, stageOptions, stagePost, stageStatus } from './cohorte-settings';
import './jira.css';

export type CohorteUpdate = (s: JiraCohorteSettings) => JiraCohorteSettings;

export interface JiraCohorteProps {
  settings: JiraCohorteSettings;
  /** FR-12: the table as shown — the first-use preselection while it was never saved. */
  draftOf: CohorteUpdate;
  info: CohorteSectionInfo;
  /** Null when not read (signed out, failed): each dropdown then offers its saved name only. */
  statuses: JiraStatusesData | null;
  error: string | null;
  onSave: (update: CohorteUpdate) => void;
}

function intro(info: CohorteSectionInfo): string {
  const version = info.version ? `cohorte ${info.version}` : 'cohorte 4.2+';
  const where = info.projects.join(', ');
  const key = info.keys[0] ?? 'ORB-412';
  const example = key.includes('-') ? key : `${key}-412`;
  const prefix = example.toLowerCase().replace(/_/g, '-');
  return (
    `${version} is set up in ${where}. A ticket taken through cohorte is filed as "${example} <name>", so its cohorte id starts ` +
    `with the Jira key (${prefix}-…) — that prefix is the whole link. While cohorte drives it, Francois mirrors each stage change ` +
    'to Jira with the map below, and its own Start / Hand back writes switch off for that ticket.'
  );
}

export default function JiraCohorte({ settings, draftOf, info, statuses, error, onSave }: JiraCohorteProps): JSX.Element {
  const on = settings.enabled;
  const shown = draftOf(settings);
  const pending = !settings.tableSaved && shown !== settings;
  // A row edit saves the table as shown (the user saw the draft and changed it).
  const onTable = (update: CohorteUpdate) => onSave((s) => update(draftOf(s)));
  const byProject = statuses?.byProject ?? null;
  return (
    <section className="jira-settings__section" aria-label="With cohorte">
      <div className="jira-cohorte__head">
        <h2 className="jira-settings__eyebrow jira-cohorte__eyebrow">
          <Icon name="cohorte" size={12} /> With cohorte
        </h2>
        <Switch label="Bridge Jira and cohorte" on={on} onChange={(enabled) => onSave((s) => ({ ...s, enabled }))} />
      </div>
      {!on ? (
        <p className="jira-settings__lede">Off — cohorte projects behave like any other in Pick up a ticket, and Francois mirrors nothing.</p>
      ) : (
        <>
          <p className="jira-settings__lede">{intro(info)}</p>
          <div className="jira-stages" role="table" aria-label="cohorte stage to Jira status">
            <div className="jira-stages__row jira-stages__row--head" role="row">
              <span role="columnheader">cohorte stage</span>
              <span role="columnheader">Jira status</span>
              <span role="columnheader">Also posts</span>
            </div>
            {STAGE_ROWS.map((row) => (
              <StageRowView key={row.group} settings={shown} group={row.group} byProject={byProject} onSave={onSave} onTable={onTable} />
            ))}
          </div>
          {pending && (
            <div className="jira-stages__draft">
              <span className="jira-settings__hint">Preselected from your workflows’ names. Nothing is mirrored until you save this map.</span>
              <Button variant="primary" onClick={() => onTable(saveTable)}>
                Save stage map
              </Button>
            </div>
          )}
          <p className="jira-settings__hint">
            Many stages, one status: Francois writes Jira only when the mapped status actually changes — the autopilot’s rounds never touch it. A
            status your workflow does not have is skipped, never guessed. Mirroring happens while Francois runs with that project open.
          </p>
          {error && <p className="jira-settings__error">{error}</p>}
          <div className="jira-writes">
            <SwitchRow
              title="A Jira ticket in To Do counts as validated"
              description="Skips cohorte’s CP0 — you still confirm the filing once (cohorte asks for yes)"
              on={settings.todoCountsAsValidated}
              onChange={(todoCountsAsValidated) => onSave((s) => ({ ...s, todoCountsAsValidated }))}
            />
            <SwitchRow
              title="Offer “Through cohorte” first in Pick up a ticket"
              description="For the projects above that have cohorte; a plain session stays one click away"
              on={settings.offerCohorteFirst}
              onChange={(offerCohorteFirst) => onSave((s) => ({ ...s, offerCohorteFirst }))}
            />
            <SwitchRow
              title="Turn Done / Reopened in Jira into a CP4 proposal"
              description="The requester’s move and comment are shown at CP4 — recording it stays yours"
              on={settings.cp4FromJira}
              onChange={(cp4FromJira) => onSave((s) => ({ ...s, cp4FromJira }))}
            />
            <SwitchRow
              title="Post the CP1 plan on the ticket"
              description="Useful when the business follows along in Jira"
              on={stagePost(settings, 'working')}
              onChange={(v) => onSave((s) => setCp1Plan(s, v))}
            />
          </div>
        </>
      )}
    </section>
  );
}

function StageRowView({
  settings,
  group,
  byProject,
  onSave,
  onTable,
}: {
  settings: JiraCohorteSettings;
  group: StageGroup;
  byProject: JiraStatusesData['byProject'] | null;
  onSave: (update: CohorteUpdate) => void;
  onTable: (update: CohorteUpdate) => void;
}): JSX.Element {
  const row = STAGE_ROWS.find((r) => r.group === group)!;
  const status = stageStatus(settings, group);
  const options = stageOptions(byProject, status);
  const label = row.stages.join(' · ');
  const posting = stagePost(settings, group);
  return (
    <div className="jira-stages__row" role="row">
      <span className="jira-stages__stages" role="cell">
        {row.stages.map((st, i) => (
          <span key={st}>
            {i > 0 && <span className="jira-stages__dot"> · </span>}
            {st}
          </span>
        ))}
      </span>
      <span role="cell">
        <SettingsSelect
          className={status === null ? 'jira-stages__status settings-input--unset' : 'jira-stages__status'}
          aria-label={`Jira status for ${label}`}
          value={status ?? ''}
          onChange={(e) => {
            const next = e.target.value || null;
            onTable((s) => setStageStatus(s, group, next));
          }}
        >
          <option value="">not mirrored</option>
          {options.map((o) => (
            <option key={o.name} value={o.name}>
              {o.label}
            </option>
          ))}
        </SettingsSelect>
      </span>
      <span className={posting || row.posts === null ? 'jira-stages__posts' : 'jira-stages__posts jira-stages__posts--off'} role="cell">
        {row.posts === null ? (
          <span>{row.note ?? '—'}</span>
        ) : group === 'working' ? (
          // FR-23: this row's switch is "Post the CP1 plan on the ticket", below the table.
          <span>
            {row.posts} ({posting ? 'on' : 'off'})
          </span>
        ) : (
          <>
            <span>{row.posts}</span>
            <Switch label={`${label} also posts ${row.posts}`} on={posting} onChange={(v) => onSave((s) => setStagePost(s, group, v))} />
          </>
        )}
      </span>
    </div>
  );
}

function SwitchRow({ title, description, on, onChange }: { title: string; description: string; on: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <div className="jira-writes__row">
      <div className="jira-writes__text">
        <span className="jira-writes__title">{title}</span>
        <span className="jira-writes__description">{description}</span>
      </div>
      <Switch label={title} on={on} onChange={onChange} />
    </div>
  );
}
