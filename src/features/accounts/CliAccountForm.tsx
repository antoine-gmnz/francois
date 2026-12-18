// multi-provider-codex FR-24 / multi-provider-grok FR-20 — the Accounts modal's
// add form for a vendor-CLI login, one form for every CLI (MP-4 merged the
// Codex and Grok twins).
//
// Deliberately the smallest form in this feature: such an account is a label
// and a config home (CODEX_HOME, GROK_HOME, …), and nothing else. There is no
// base URL to normalize, no key to keep out of the store, and nothing to Test —
// the CLI's own login is the test, and it happens from the row afterwards.
//
// Which command saves it, and what the label field suggests, come from the
// provider catalog (`ProviderSpec.cliAccount`); the input's id keeps the
// per-CLI shape (`acc-<cli>-label-input`) the two forms had.
//
// Same shape as EndpointForm otherwise: opens inline above the list, reuses that
// form's CSS classes rather than inventing a parallel set, and every decision it
// makes is a pure function from accounts.ts.

import { useEffect, useRef, useState } from 'react';
import type { AppError } from '../../../contract/common';
import { useDelayedFlag } from '../../lib/hooks/useDelayedFlag';
import { useMounted } from '../../lib/hooks/useMounted';
import { Button } from '../../ui/Button';
import { Caret } from '../../ui/Loaders';
import './accounts.css';
import type { CliToolId } from '../../../contract/multi-account';
import { cliAccountAddPayload, cliAccountSaveDisabled, endpointErrorLine } from './accounts';
import type { CliAccountRoute } from './providers';

interface Props {
  /** The CLI this login runs (`ProviderSpec.cliLogin`) — names the input. */
  cli: CliToolId;
  route: CliAccountRoute;
  onCancel: () => void;
  onSaved: () => void;
}

export function CliAccountForm({ cli, route, onCancel, onSaved }: Props) {
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<AppError | null>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const alive = useMounted();
  const inputId = `acc-${cli}-label-input`;

  useEffect(() => {
    labelRef.current?.focus();
  }, []);

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await route.add(cliAccountAddPayload(label));
      if (!alive.current) return;
      if (res.ok) onSaved();
      else setSaveError(res.error);
    } catch {
      if (alive.current) setSaveError({ code: 'INTERNAL', message: 'Could not reach the core' });
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  const resultLine = saveError !== null ? endpointErrorLine(saveError) : null;
  // Nothing under 300ms — a save that settles fast never gets a caret flash.
  const showSaveCaret = useDelayedFlag(saving, 300);

  return (
    <div className="acc-endpoint-form">
      <div className="acc-endpoint-row">
        <label className="acc-endpoint-label" htmlFor={inputId}>
          Label
        </label>
        <input
          id={inputId}
          ref={labelRef}
          className="acc-endpoint-input"
          value={label}
          placeholder={route.placeholder}
          onChange={(e) => {
            setLabel(e.target.value);
            setSaveError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !cliAccountSaveDisabled(label, saving)) void save();
          }}
        />
        <span className="acc-endpoint-hint">sign in from the row once it exists</span>
      </div>

      <div
        className={`acc-endpoint-result acc-endpoint-result--${resultLine !== null ? 'error' : 'dim'}`}
        role="status"
        aria-live="polite"
      >
        {resultLine}
      </div>

      <div className="acc-endpoint-actions">
        <Button variant="primary" onClick={save} disabled={cliAccountSaveDisabled(label, saving)}>
          {showSaveCaret ? <Caret>Save</Caret> : 'Save'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
