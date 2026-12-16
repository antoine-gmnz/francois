// multi-account A2 — "Use existing folder": register a Claude Code config
// folder the user already has (e.g. ~/.claude-perso). Three ways in, so the
// OS dialog (which hides dot-folders) is never the only one: the signed-in
// ~/.claude* folders found automatically, a pasted path (`~` accepted), and
// Browse….

import { homeDir } from '@tauri-apps/api/path';
import { useEffect, useState } from 'react';
import type { AppError } from '../../../contract/common';
import type { ExistingDirFound } from '../../../contract/multi-account';
import { accountAddExisting, accountFindExisting, accountPickExisting } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { Button } from '../../ui/Button';
import './accounts.css';
import { endpointErrorLine } from './accounts';
import { existingDirChoice, existingDirPath } from './existing-dir';

interface Props {
  onCancel: () => void;
  onSaved: () => void;
}

export function ExistingFolderForm({ onCancel, onSaved }: Props) {
  const [found, setFound] = useState<ExistingDirFound[] | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const alive = useMounted();

  useEffect(() => {
    void accountFindExisting()
      .then((res) => alive.current && setFound(res.ok ? res.data : []))
      .catch(() => alive.current && setFound([]));
    void homeDir()
      .then((h) => alive.current && setHome(h.replace(/\/$/, '')))
      .catch(() => undefined);
  }, [alive]);

  async function add(configDir: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await accountAddExisting({ configDir });
      if (!alive.current) return;
      if (res.ok) onSaved();
      else setError(res.error);
    } catch {
      if (alive.current) setError({ code: 'INTERNAL', message: 'Could not reach the core' });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function browse() {
    setError(null);
    try {
      const res = await accountPickExisting();
      if (!alive.current) return;
      if (!res.ok) setError(res.error);
      else if (res.data !== null) setPath(res.data);
    } catch {
      if (alive.current) setError({ code: 'INTERNAL', message: 'Could not reach the core' });
    }
  }

  const typed = existingDirPath(path);
  const resultLine = error !== null ? endpointErrorLine(error) : null;

  return (
    <div className="acc-endpoint-form">
      <div className="acc-endpoint-row">
        <span className="acc-endpoint-label">Found</span>
        <span className="acc-endpoint-hint">
          {found === null
            ? 'looking for ~/.claude* folders…'
            : found.length === 0
              ? 'no other signed-in ~/.claude* folder'
              : 'signed-in Claude Code folders in your home'}
        </span>
      </div>
      {found?.map((f) => (
        <div className="acc-endpoint-row" key={f.configDir}>
          <Button size="sm" disabled={busy} onClick={() => void add(f.configDir)}>
            Use {existingDirChoice(f, home)}
          </Button>
        </div>
      ))}

      <div className="acc-endpoint-row">
        <label className="acc-endpoint-label" htmlFor="acc-existing-path">
          Folder
        </label>
        <input
          id="acc-existing-path"
          className="acc-endpoint-input"
          value={path}
          placeholder="~/.claude-perso"
          onChange={(e) => {
            setPath(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed !== null && !busy) void add(typed);
          }}
        />
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void browse()}>
          Browse…
        </Button>
      </div>

      <div
        className={`acc-endpoint-result acc-endpoint-result--${resultLine !== null ? 'error' : 'dim'}`}
        role="status"
        aria-live="polite"
      >
        {resultLine}
      </div>

      <div className="acc-endpoint-actions">
        <Button variant="primary" disabled={busy || typed === null} onClick={() => typed !== null && void add(typed)}>
          Add
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
