// jira-tickets FR-11 (JI-3) — Settings › Jira · WHAT FRANCOIS MAY WRITE TO JIRA (Figma 66): the
// four switches in fixed order, the two transition targets picked from the workflows' own status
// names. A transition with no picked status reads *pick a status* and stays off (never guessed).
// With several accounts (jira-multi-account FR-38, Figma 75 `465:56141`) the switches stay here and
// the statuses go with each account, in JiraAccountSettings.tsx.

import type { ReactNode } from 'react';
import type { JiraConnection, JiraConnectionOptions, JiraSettings, JiraStatusesData, JiraWriteSettings } from '../../../contract/jira-tickets';
import { optionsOf } from '../../lib/jira-resolve';
import { Switch } from '../../ui/Switch';
import { type SettingsUpdate } from './jira-settings';
import { transitionLine } from './jira-settings-accounts';
import { StatusSelect } from './JiraAccountSettings';

export interface JiraWritesProps {
  settings: JiraSettings;
  connections: readonly JiraConnection[];
  /** The only account's. Null when not read (signed out, off, failed): the picker then offers the saved name only. */
  statuses: JiraStatusesData | null;
  error: string | null;
  /** jira-cohorte-bridge FR-23: With cohorte is shown, so say these writes are off for its tickets. */
  cohorteNote?: boolean;
  onSave: (update: SettingsUpdate) => void;
  onOptions: (patch: Partial<Omit<JiraConnectionOptions, 'connectionId'>>) => void;
}

export default function JiraWrites({ settings, connections, statuses, error, cohorteNote = false, onSave, onOptions }: JiraWritesProps): JSX.Element {
  const w = settings.writes;
  const only = connections.length === 1 ? optionsOf(settings, connections[0].id) : null;
  const start = transitionLine(settings, connections, 'startStatus', 'unticked per ticket in the picker');
  const handBack = transitionLine(settings, connections, 'handBackStatus', 'unticked per ticket when you hand it back');
  const set = (patch: Partial<JiraWriteSettings>) => onSave((s) => ({ ...s, writes: { ...s.writes, ...patch } }));
  return (
    <section className="jira-settings__section" aria-label="What Francois may write to Jira">
      <h2 className="jira-settings__eyebrow">What Francois may write to Jira</h2>
      <p className="jira-settings__lede">
        Every write is shown before it happens and posted as you{only ? '' : ', with the account the ticket comes from'}. Francois never closes, deletes or reassigns tickets, and never edits a
        description.
      </p>
      <div className="jira-writes">
        {only ? (
          <>
            <TransitionRow
              lead="Start work moves the ticket to"
              description="The one write that happens on Start — unticked per ticket in the picker"
              status={only.startStatus}
              on={w.startTransition}
              statuses={statuses}
              onStatus={(startStatus) => onOptions({ startStatus })}
              onToggle={(startTransition) => set({ startTransition })}
            />
            <TransitionRow
              lead="Hand back moves the ticket to"
              description="Status names are read from each project's workflow"
              status={only.handBackStatus}
              on={w.handBackTransition}
              statuses={statuses}
              onStatus={(handBackStatus) => onOptions({ handBackStatus })}
              onToggle={(handBackTransition) => set({ handBackTransition })}
            />
          </>
        ) : (
          <>
            <WriteRow title="Start work moves the ticket" description={start.text}>
              <Switch label="Start work moves the ticket" on={start.possible && w.startTransition} disabled={!start.possible} onChange={(startTransition) => set({ startTransition })} />
            </WriteRow>
            <WriteRow title="Hand back moves the ticket" description={handBack.text}>
              <Switch label="Hand back moves the ticket" on={handBack.possible && w.handBackTransition} disabled={!handBack.possible} onChange={(handBackTransition) => set({ handBackTransition })} />
            </WriteRow>
          </>
        )}
        <WriteRow title="Hand back posts a summary comment" description="Drafted by the session, edited by you">
          <Switch label="Hand back posts a summary comment" on={w.handBackComment} onChange={(handBackComment) => set({ handBackComment })} />
        </WriteRow>
        <WriteRow title="Log work time" description="From the sessions' active time">
          <Switch label="Log work time" on={w.worklog} onChange={(worklog) => set({ worklog })} />
        </WriteRow>
      </div>
      {cohorteNote && <p className="jira-settings__hint">Off for tickets cohorte drives — see With cohorte.</p>}
      {error && <p className="jira-settings__error">{error}</p>}
    </section>
  );
}

function WriteRow({ title, description, children }: { title: ReactNode; description: string; children: ReactNode }): JSX.Element {
  return (
    <div className="jira-writes__row">
      <div className="jira-writes__text">
        <span className="jira-writes__title">{title}</span>
        <span className="jira-writes__description">{description}</span>
      </div>
      {children}
    </div>
  );
}

function TransitionRow({
  lead,
  description,
  status,
  on,
  statuses,
  onStatus,
  onToggle,
}: {
  lead: string;
  description: string;
  status: string | null;
  on: boolean;
  statuses: JiraStatusesData | null;
  onStatus: (s: string | null) => void;
  onToggle: (on: boolean) => void;
}): JSX.Element {
  const picked = status !== null;
  return (
    <WriteRow
      title={
        <span className="jira-writes__lead">
          {lead}
          <StatusSelect className="jira-writes__status" label={`${lead} status`} value={status} statuses={statuses} onChange={onStatus} />
        </span>
      }
      description={picked ? description : 'Pick a status — this write stays off until one is chosen'}
    >
      <Switch label={lead} on={picked && on} disabled={!picked} onChange={onToggle} />
    </WriteRow>
  );
}
