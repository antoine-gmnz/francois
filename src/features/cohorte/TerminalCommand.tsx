// cohorte-native-v4 FR-31 — a command the person runs in a terminal, with Copy.

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { clearTimedHandle, createTimerHandle, scheduleTimedClear, type TimerHandle } from '../../lib/hooks/useTimedError';
import { Button } from '../../ui/Button';
import './cohorte.css';

const COPIED_MS = 1_200;

export default function TerminalCommand({ command }: { command: string }): JSX.Element {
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
    <div className="cohorte-card__terminal-row">
      <code className="cohorte-card__terminal-cmd">{command}</code>
      <Button size="sm" variant="ghost" onClick={copy} aria-label={`Copy ${command}`}>
        {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
