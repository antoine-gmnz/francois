// FRAN-47 (TC-6) — the subagent dispatch line (Figma 360:36600). Replaces the
// purple dispatch banner: one row per RUN of dispatches — the provider marks,
// `N subagents`, `name on Provider · …`, then `View →`, which opens the run's
// agent tabs. The marks are static here; the live state is wired elsewhere.
//
// The runs come from the transcript through `SubagentRunsContext` (see
// ./subagent-line): the run's first block draws the line, the others draw
// nothing. Outside the session transcript (an agent tab's own trail) there is
// no context, and each dispatch draws its own one-agent line.

import { useContext, useState } from 'react';
import type { SessionId } from '../../../contract/common';
import type { SubagentConversationBlock } from '../../../contract/conversation-view';
import { agentsList } from '../../lib/api';
import { useSessionMeta } from '../../lib/hooks/useSessionMeta';
import { useStore } from '../../lib/store';
import { ProviderMark } from '../../ui/ProviderMark';
import { providerMarkLabel, sessionProvider } from '../../ui/provider-mark';
import { resolveSubagentRefs, subagentLineText } from './subagent-line';
import { SubagentRunsContext } from './subagent-runs-context';
import './subagent-line.css';

export function SubagentLine({ b, sessionId: ownSessionId }: { b: SubagentConversationBlock; sessionId?: SessionId }) {
  const ctx = useContext(SubagentRunsContext);
  const sessionId = ctx?.sessionId ?? ownSessionId ?? null;
  const session = useSessionMeta(sessionId);
  const accounts = useStore((s) => s.accounts);
  const openAgentTab = useStore((s) => s.openAgentTab);
  const setMainTab = useStore((s) => s.setMainTab);
  const [opening, setOpening] = useState(false);

  const slot = ctx?.runs.get(b.blockId);
  if (slot && !slot.lead) return null;
  const members = slot?.lead ? slot.members : [b];
  const names = members.map((m) => m.agentName);

  // A session's subagents run on its own runtime (a Claude Code session's are
  // all Claude), so the run carries one mark. With no session there is no
  // honest provider to name, and the line says only the names.
  const provider = session ? sessionProvider(session, accounts) : null;
  const label = provider ? providerMarkLabel(provider) : null;
  const text = subagentLineText(names, label ?? '');
  const list = label ? text.list : names.join(' · ');

  const view = async () => {
    if (!sessionId || opening) return;
    setOpening(true);
    const res = await agentsList(sessionId);
    setOpening(false);
    const refs = res.ok ? resolveSubagentRefs(names, res.data).filter((r) => r !== null) : [];
    if (refs.length === 0) {
      // Nothing to match the names against (an agent from before a restart, a
      // failed list): the agents panel still lists what the session has.
      setMainTab('agents');
      return;
    }
    // Last first, so every tab gets its chip and the run's first agent is the
    // one left showing.
    for (const a of [...refs].reverse()) openAgentTab(sessionId, { id: a.id, name: a.name, status: a.status });
  };

  return (
    <div className="subagent-line" title={b.agentModel ? `${list} · ${b.agentModel}` : list}>
      {provider && (
        <span className="subagent-line__marks">
          <ProviderMark provider={provider} size={16} title="" />
        </span>
      )}
      <span className="subagent-line__count">{text.count}</span>
      <span className="subagent-line__list">{list}</span>
      {sessionId && (
        <button type="button" className="subagent-line__view" onClick={() => void view()} disabled={opening}>
          View →
        </button>
      )}
    </div>
  );
}
