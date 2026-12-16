// cohorte-native-v4 FR-32 — the in-card confirmation strip. Cohorte's own prompt
// (plain monospace, ANSI stripped) and a single empty field. The user types
// Cohorte's `yes` themselves and presses Enter; there is no confirm button and no
// way for anything but typed characters to reach the PTY (FR-16).

import { ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useCohorteStore } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { closeConfirm, hasStrip, registerStripFocus } from './actions';
import { CONFIRM_IDLE_MS, CONFIRM_RESULT_MS, confirmOutcome, decisionLabel, lastLines } from './confirm';
import { submitTyped } from './confirm-input';
import './cohorte.css';

const SHOWN_LINES = 8;

/**
 * `prompt` (jira-cohorte-bridge FR-20c): the question the strip asks beside its field — the CP4
 * card from Jira passes *Record CP4 as accepted? Type yes*. Absent, the strip is unchanged.
 */
export default function ConfirmStrip({
  root,
  prompt,
  cancelLabel = 'Cancel',
  escHint,
}: {
  root: string;
  prompt?: string | null;
  /** jira-epic-cohorte §73b: the CP0 sitting's *Stop here*. Same action: the strip is closed. */
  cancelLabel?: string;
  /** Said before the idle line (the sitting's *Esc stops here.*). */
  escHint?: string;
}): JSX.Element | null {
  const confirm = useCohorteStore((s) => s.confirms[root]);
  // The typed text lives here, empty on every open, and nowhere else (not in the reply drafts).
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState<string | null>(null);
  // A new confirmation on this root (the CP0 sitting's next ticket) starts from an empty field:
  // nothing typed for one ticket ever reaches the next (jira-epic-cohorte FR-38).
  const [typedFor, setTypedFor] = useState(confirm?.confirmId);
  if (typedFor !== confirm?.confirmId) {
    setTypedFor(confirm?.confirmId);
    setTyped('');
    setNote(null);
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const exited = confirm?.exitCode !== null && confirm?.exitCode !== undefined;
  const outcome = confirm ? confirmOutcome({ exitCode: confirm.exitCode, submitted: confirm.submitted, elapsedMs: Date.now() - confirm.startedAt }) : 'running';

  // The strip is the only view of its PTY: when it goes away for good (the card was dropped by a
  // poll, the user navigated off) the confirmation is closed — the PTY killed if still alive, so
  // nothing runs unseen and the root is never left locked. Deferred one tick so a StrictMode
  // remount, which re-registers synchronously, is not mistaken for leaving.
  useEffect(() => {
    const off = registerStripFocus(root, () => inputRef.current?.focus());
    return () => {
      off();
      setTimeout(() => {
        if (!hasStrip(root)) closeConfirm(root);
      }, 0);
    };
  }, [root]);
  useEffect(() => {
    if (confirm && !exited) inputRef.current?.focus();
  }, [confirm?.confirmId, exited]); // eslint-disable-line react-hooks/exhaustive-deps

  // A clean exit shows Cohorte's result for a moment, then the strip collapses.
  useEffect(() => {
    if (outcome !== 'done') return;
    const t = setTimeout(() => closeConfirm(root), CONFIRM_RESULT_MS);
    return () => clearTimeout(t);
  }, [outcome, root]);

  if (!confirm) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeConfirm(root);
      return;
    }
    // Enter submits what was typed — never a held-down repeat, never mid-composition.
    if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const text = typed;
    setTyped('');
    void submitTyped(root, confirm.confirmId, text).then((r) => setNote(r.ok ? null : r.message));
  };

  const shown = lastLines(confirm.output, SHOWN_LINES);
  return (
    <div className="cohorte-confirm" role="group" aria-label={decisionLabel(confirm.decision)}>
      <div className="cohorte-confirm__head">
        <ShieldCheck size={13} aria-hidden />
        <span>{decisionLabel(confirm.decision)}</span>
        <code className="cohorte-confirm__cmd">{confirm.command}</code>
      </div>
      <pre className="cohorte-confirm__out" aria-live="polite">
        {shown.length > 0 ? shown.join('\n') : 'Waiting for Cohorte…'}
      </pre>
      {outcome === 'timed-out' && <p className="cohorte-confirm__note">Timed out — nothing was changed.</p>}
      {outcome === 'declined' && <p className="cohorte-confirm__note">Cohorte did not apply this (exit {confirm.exitCode}).</p>}
      {note && <p className="cohorte-confirm__note cohorte-confirm__note--error">{note}</p>}
      {!exited && (
        <div className="cohorte-confirm__row">
          {prompt && <span className="cohorte-confirm__ask">{prompt}</span>}
          <input
            ref={inputRef}
            className="cohorte-confirm__field"
            aria-label="Type yes to confirm"
            placeholder="Type yes to confirm"
            value={typed}
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button variant="ghost" size="sm" onClick={() => closeConfirm(root)}>
            {cancelLabel}
          </Button>
        </div>
      )}
      {exited && outcome !== 'done' && (
        <div className="cohorte-confirm__row">
          <Button variant="ghost" size="sm" onClick={() => closeConfirm(root)}>
            Close
          </Button>
        </div>
      )}
      <p className="cohorte-confirm__hint">
        {escHint && `${escHint} `}Idle for {Math.round(CONFIRM_IDLE_MS / 60_000)} minutes and it is cancelled — nothing runs until you type.
      </p>
    </div>
  );
}
