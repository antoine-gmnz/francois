// cohorte-native-v4 FR-33 — "New ticket": title, need, type, criteria →
// `ticket create --status validate` (one relayed call).

import { useState } from 'react';
import type { CohorteTicket } from '../../../contract/cohorte-native-v4';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { SettingsField, SettingsSelect } from '../../ui/Settings';
import { runRelay } from './actions';
import { missingForValidation, newTicketAction } from './tickets';
import './cohorte.css';

type TicketType = CohorteTicket['type'];

export default function NewTicketForm({ root, onDone }: { root: string; onDone: () => void }): JSX.Element {
  const [title, setTitle] = useState('');
  const [need, setNeed] = useState('');
  const [type, setType] = useState<TicketType>('feature');
  const [criteria, setCriteria] = useState('');
  const [parent, setParent] = useState('');
  const tickets = useCohorteStore((s) => s.roots[root]?.tickets);
  const epics = (tickets ?? []).filter((t) => t.type === 'epic' && t.status !== 'done' && t.status !== 'rejected');
  const epic = type === 'epic';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const action = newTicketAction({ title, need, type, criteria, parent });
  const missing = missingForValidation({ type, need, criteria: criteria.split('\n') });
  const ready = action !== null && missing === null;

  const submit = () => {
    if (!ready || busy) return;
    setBusy(true);
    void runRelay(root, '__new__', action).then((err) => {
      setBusy(false);
      if (err) setError(err);
      else onDone();
    });
  };

  return (
    <div className="cohorte-new" role="form" aria-label="New ticket">
      <SettingsField label="Title">
        <input className="settings-input" value={title} maxLength={200} autoFocus onChange={(e) => setTitle(e.target.value)} />
      </SettingsField>
      <SettingsField label="Need">
        <textarea className="settings-input" rows={3} value={need} onChange={(e) => setNeed(e.target.value)} />
      </SettingsField>
      <SettingsField label="Type">
        <SettingsSelect value={type} onChange={(e) => setType(e.target.value as TicketType)}>
          <option value="feature">feature</option>
          <option value="bug">bug</option>
          <option value="tech">tech</option>
          <option value="epic">epic</option>
        </SettingsSelect>
      </SettingsField>
      {!epic && epics.length > 0 && (
        <SettingsField label="Epic">
          <SettingsSelect value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">none</option>
            {epics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </SettingsSelect>
        </SettingsField>
      )}
      {!epic && (
        <SettingsField label="Criteria" hint="One per line.">
          <textarea className="settings-input" rows={3} value={criteria} onChange={(e) => setCriteria(e.target.value)} />
        </SettingsField>
      )}
      {error && <p className="cohorte-card__error" role="alert">{error}</p>}
      {action && missing && <p className="cohorte-card__hint">{missing}</p>}
      <div className="cohorte-card__actions">
        <Button size="sm" variant="primary" busy={busy} disabled={!ready || busy} onClick={submit}>
          Create ticket
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
