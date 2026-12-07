// cohorte-native-v4 FR-31 — a CP2 question Cohorte answers only at a terminal
// (security / irreversible / cost). Continue cannot get past it, so the card
// says where the answer goes and hands over the exact command to run.

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { clearTimedHandle, createTimerHandle, scheduleTimedClear, type TimerHandle } from '../../lib/hooks/useTimedError';
import { Button } from '../../ui/Button';
import { terminalCommand } from './waiting-card';
import './cohorte.css';

const COPIED_MS = 1_200;

export default function TerminalAnswer({ root, ticket }: { root: string; ticket: string }): JSX.Element {
  const command = terminalCommand(ticket, root);
  const [copied, setCopied] = useState(false);
  const timer = useRef<TimerHandle>(createTimerHandle());
  useEffect(() => () => clearTimedHandle(timer.current), []);

  const copy = () => {
    void navigator.clipboard
      ?.writeText(command)
      .then(() => {
        setCopied(true);
        scheduleTimedClear(timer.current, () => setCopied(false), COPIED_MS);
      })
      .catch(() => {
        /* clipboard denied — the command is on screen to copy by hand */
      });
  };

  return (
    <div className="cohorte-card__terminal">
      <p className="cohorte-card__terminal-text">
        Cohorte takes the answer to this question only at a terminal, so Continue cannot get past it. Run this in a terminal, or answer with Correct.
      </p>
      <div className="cohorte-card__terminal-row">
        <code className="cohorte-card__terminal-cmd">{command}</code>
        <Button size="sm" variant="ghost" onClick={copy} aria-label={`Copy ${command}`}>
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}
