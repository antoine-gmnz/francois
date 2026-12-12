// cohorte-native-v4 FR-31 — a CP2 question Cohorte answers only at a terminal
// (security / irreversible / cost). Continue cannot get past it, so the card
// says where the answer goes and hands over the exact command to run.

import TerminalCommand from './TerminalCommand';
import { terminalCommand } from './waiting-card';
import './cohorte.css';

export default function TerminalAnswer({ root, ticket }: { root: string; ticket: string }): JSX.Element {
  return (
    <div className="cohorte-card__terminal">
      <p className="cohorte-card__terminal-text">
        Cohorte takes the answer to this question only at a terminal, so Continue cannot get past it. Run this in a terminal, or answer with Correct.
      </p>
      <TerminalCommand command={terminalCommand(ticket, root)} />
    </div>
  );
}
