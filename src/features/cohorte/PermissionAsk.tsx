// cohorte-native-v4 FR-31 — a permission the lead needed and nobody could give:
// a background drive stops on it, and Cohorte takes the answer only at a terminal.
// The card shows what it wanted to run and, while framing, the command that allows it
// (`null` at CP1: approving in a terminal would also run the whole build there).

import type { PendingApproval } from './agent-output';
import TerminalCommand from './TerminalCommand';
import './cohorte.css';

export default function PermissionAsk({ ask, command }: { ask: PendingApproval; command: string | null }): JSX.Element {
  return (
    <div className="cohorte-card__terminal">
      <p className="cohorte-card__title">The lead needs your permission to run {ask.tool}</p>
      {ask.command && <pre className="cohorte-card__command scz">{ask.command}</pre>}
      <p className="cohorte-card__terminal-text">
        It ran in the background, where Cohorte cannot take a permission, so it stopped.
        {command ? ' To allow it, run this in a terminal and type y when it asks:' : ' Use Correct to tell it to do without.'}
      </p>
      {command && <TerminalCommand command={command} />}
    </div>
  );
}
