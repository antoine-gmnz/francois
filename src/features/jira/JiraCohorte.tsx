// jira-cohorte-bridge FR-21–FR-23 (JI-12, FRAN-39) — Settings › Jira · WITH COHORTE (Figma 70
// `349:34913`, light L70 `349:35867`): the bridge switch in the header, the intro, the stage →
// status table (cohorte stages mono · a status dropdown fed by the mapped workflows' own names ·
// also posts), the footer line and the four switches. Rendered only when a mapped project has
// cohorte detected (the page decides). Every edit saves at once (`jira_saveCohorteSettings`); a
// never-saved table shows its preselection as a draft that only Save or a row edit persists (FR-12);
// the mirror (JI-10) reads the saved table at the next stage change, so nothing past is rewritten.
//
// jira-multi-account FR-52 / FR-53 (MJ-9, Figma 76 `465:56517`): the table is an account's own, with
// the names of its own workflows. One account: the section is the one of before. Several: one table
// per account that has a project with cohorte, under its name, its CP1 plan switch on its own row.
// `StageTable` stands alone, so that a page that folds each account's settings can place it there.

import { useEffect, useState } from 'react';
import type { JiraCohorteSettings, JiraCohorteTable, StageGroup } from '../../../contract/jira-cohorte-bridge';
import type { JiraConnectionId, JiraStatusesData } from '../../../contract/jira-tickets';
import { jiraProjectStatuses } from '../../lib/api';
import { ambiguousKeys, ambiguousLine } from '../../lib/cohorte-jira-root';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useJiraStore } from '../../lib/jiraStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { SettingsSelect } from '../../ui/Settings';
import { Switch } from '../../ui/Switch';
import {
  type CohorteSectionInfo,
  saveTable,
  setCp1Plan,
  setStagePost,
  setStageStatus,
  shownTable,
  STAGE_ROWS,
  stageOptions,
  stagePost,
  stageStatus,
  type TableUpdate,
  tableAccounts,
  tableOf,
  updateTable,
} from './cohorte-settings';
import './jira.css';

export type CohorteUpdate = (s: JiraCohorteSettings) => JiraCohorteSettings;

/** Null = not read (signed out, failed): each dropdown then offers its saved name only. */
export type StatusesByAccount = Readonly<Record<JiraConnectionId, JiraStatusesData | null>>;

export interface JiraCohorteProps {
  settings: JiraCohorteSettings;
  info: CohorteSectionInfo;
  /** What the page read already; the statuses of an account it does not name are read here. */
  statuses: StatusesByAccount;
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

/** The workflow names of each account in `ids`: the page's, else read here once it is connected. */
function useStatuses(ids: readonly JiraConnectionId[], given: StatusesByAccount): StatusesByAccount {
  const connections = useJiraStore((s) => s.connections);
  const mapped = useJiraStore((s) => s.settings?.mappings.map((m) => `${m.connectionId}:${m.jiraProjectKey}`).join(',') ?? '');
  const [read, setRead] = useState<StatusesByAccount>({});
  const missing = ids.filter((id) => !(id in given) && connections?.some((c) => c.id === id && c.state === 'connected'));
  useEffect(() => {
    let live = true;
    for (const id of missing) {
      void jiraProjectStatuses(id)
        .then((r) => live && r.ok && setRead((all) => ({ ...all, [id]: r.data })))
        .catch(() => {});
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per account, and when the mapped set changes
  }, [missing.join(','), mapped]);
  return { ...read, ...given };
}

export default function JiraCohorte({ settings, info, statuses, error, onSave }: JiraCohorteProps): JSX.Element {
  const on = settings.enabled;
  const connections = useJiraStore((s) => s.connections);
  const mappings = useJiraStore((s) => s.settings?.mappings);
  const projects = useStore((s) => s.projects);
  const detections = useCohorteStore((s) => s.detections);
  const accounts = tableAccounts(info, connections);
  const several = (connections?.length ?? 0) > 1;
  const known = useStatuses(on ? accounts.map((a) => a.id) : [], statuses);
  const ambiguous = ambiguousKeys({ mappings: mappings ?? [], connections, projects, detections });
  const onTable = (id: JiraConnectionId) => (update: TableUpdate) => onSave((s) => updateTable(s, id, update));
  const only = several ? undefined : accounts[0]?.id;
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
          {ambiguous.map((k) => (
            <p key={`${k.root}:${k.jiraProjectKey}`} className="jira-settings__hint" role="status">
              {ambiguousLine(k)}
            </p>
          ))}
          {accounts.map((a) => (
            <StageTable key={a.id} label={several ? a.label : null} table={tableOf(settings, a.id)} statuses={known[a.id] ?? null} onChange={onTable(a.id)} />
          ))}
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
            {only && (
              <SwitchRow
                title="Post the CP1 plan on the ticket"
                description="Useful when the business follows along in Jira"
                on={stagePost(tableOf(settings, only), 'working')}
                onChange={(v) => onTable(only)((t) => setCp1Plan(t, v))}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}

export interface StageTableProps {
  /** The account's name; null with one account: the CP1 plan switch is then below, for the page. */
  label: string | null;
  table: JiraCohorteTable;
  statuses: JiraStatusesData | null;
  onChange: (update: TableUpdate) => void;
}

/** One account's stage → status map. */
export function StageTable({ label, table, statuses, onChange }: StageTableProps): JSX.Element {
  const byProject = statuses?.byProject ?? null;
  // FR-12: the table as shown — the first-use preselection while it was never saved.
  const draftOf = (t: JiraCohorteTable) => shownTable(t, byProject);
  const shown = draftOf(table);
  const pending = !table.tableSaved && shown !== table;
  // A row edit saves the table as shown (the user saw the draft and changed it).
  const onRow = (update: TableUpdate) => onChange((t) => update(draftOf(t)));
  return (
    <>
      {label && <h3 className="jira-stages__account truncate">{label}</h3>}
      <div className="jira-stages" role="table" aria-label={label ? `cohorte stage to Jira status, ${label}` : 'cohorte stage to Jira status'}>
        <div className="jira-stages__row jira-stages__row--head" role="row">
          <span role="columnheader">cohorte stage</span>
          <span role="columnheader">Jira status</span>
          <span role="columnheader">Also posts</span>
        </div>
        {STAGE_ROWS.map((row) => (
          <StageRowView key={row.group} table={shown} group={row.group} byProject={byProject} cp1Here={label !== null} onPost={onChange} onRow={onRow} />
        ))}
      </div>
      {pending && (
        <div className="jira-stages__draft">
          <span className="jira-settings__hint">Preselected from your workflows’ names. Nothing is mirrored until you save this map.</span>
          <Button variant="primary" onClick={() => onRow(saveTable)}>
            Save stage map
          </Button>
        </div>
      )}
    </>
  );
}

function StageRowView({
  table,
  group,
  byProject,
  cp1Here,
  onPost,
  onRow,
}: {
  table: JiraCohorteTable;
  group: StageGroup;
  byProject: JiraStatusesData['byProject'] | null;
  /** With several accounts the CP1 plan is a switch of this row; else one below the table. */
  cp1Here: boolean;
  onPost: (update: TableUpdate) => void;
  onRow: (update: TableUpdate) => void;
}): JSX.Element {
  const row = STAGE_ROWS.find((r) => r.group === group)!;
  const status = stageStatus(table, group);
  const options = stageOptions(byProject, status);
  const label = row.stages.join(' · ');
  const posting = stagePost(table, group);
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
            onRow((t) => setStageStatus(t, group, next));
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
        ) : group === 'working' && !cp1Here ? (
          // FR-23: this row's switch is "Post the CP1 plan on the ticket", below the table.
          <span>
            {row.posts} ({posting ? 'on' : 'off'})
          </span>
        ) : (
          <>
            <span>{row.posts}</span>
            <Switch label={`${label} also posts ${row.posts}`} on={posting} onChange={(v) => onPost((t) => setStagePost(t, group, v))} />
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
