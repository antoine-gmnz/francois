// cohorte-native-v4 FR-34 (agent output) — what the feature's agents said: one
// run at a time (the lead's, then each stage's), its words, the questions it
// asked, your replies, and its tool calls folded into one line per burst.

import { useState } from 'react';
import type { CohorteFeatureState } from '../../../contract/cohorte-native-v4';
import { defaultRun, outputItems, runChoices, toolsLine } from './agent-output';
import { clock } from './feature-detail';
import RunQuestions from './RunQuestions';
import { costLabel } from './settings';
import { useCohorteRun } from './useCohorteRun';
import './cohorte.css';
import './feature-view.css';

export default function AgentOutput({ root, state, now }: { root: string; state: CohorteFeatureState; now: number }): JSX.Element | null {
  const f = state.feature;
  const choices = runChoices(f);
  const [picked, setPicked] = useState<string | null>(null);
  const runId = picked && choices.some((c) => c.runId === picked) ? picked : defaultRun(f);
  const live = state.drive?.running === true && runId === f.currentRunId;
  const run = useCohorteRun({ root, projectId: f.projectId, runId, stamp: f.updatedAt, live: live || state.drive?.running === true });
  if (choices.length === 0) return null;

  const items = run ? outputItems(run.entries) : [];
  return (
    <section className="cohorte-block cohorte-output" aria-label="Run transcript">
      <h3 className="cohorte-block__title">
        Run transcript
        {run && (
          <span className="cohorte-block__meta">
            {[run.command, run.model, run.status].filter(Boolean).join(' · ')}
          </span>
        )}
      </h3>
      {choices.length > 1 && (
        <div className="cohorte-output__runs">
          {choices.map((c) => (
            <button
              key={c.runId}
              type="button"
              className={`cohorte-output__run${c.runId === runId ? ' cohorte-output__run--on' : ''}`}
              aria-pressed={c.runId === runId}
              onClick={() => setPicked(c.runId)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
      {!run ? (
        <p className="cohorte-block__empty">No record of this run yet.</p>
      ) : (
        <ol className="cohorte-output__list">
          {run.dropped > 0 && <li className="cohorte-output__dropped">{run.dropped} earlier entries not shown</li>}
          {items.map((it) => {
            switch (it.kind) {
              case 'text':
                return (
                  <li key={it.key} className="cohorte-output__text">
                    {it.text}
                  </li>
                );
              case 'reply':
                return (
                  <li key={it.key} className="cohorte-output__reply">
                    <span className="cohorte-output__who">You</span>
                    {it.text}
                  </li>
                );
              case 'question':
                // the open one is answered in the waiting card above — not repeated here
                return it.answered ? (
                  <li key={it.key} className="cohorte-output__question">
                    <span className="cohorte-output__who">Asked you</span>
                    <RunQuestions questions={it.questions} />
                  </li>
                ) : (
                  <li key={it.key} className="cohorte-output__question cohorte-output__question--open">
                    <span className="cohorte-output__who">
                      Asks you {it.questions.length} question{it.questions.length === 1 ? '' : 's'} — answer in the card above
                    </span>
                  </li>
                );
              case 'approval':
                return (
                  <li key={it.key} className={`cohorte-output__question${it.decision === null ? ' cohorte-output__question--open' : ''}`}>
                    <span className="cohorte-output__who">
                      Asked to run {it.tool} · {it.decision === 'allow' ? 'allowed' : it.decision ? 'denied' : live ? 'waiting for an answer' : 'nobody could answer, so the run stopped'}
                    </span>
                    {it.command && <pre className="cohorte-card__command scz">{it.command}</pre>}
                  </li>
                );
              case 'tools':
                return (
                  <li key={it.key} className="cohorte-output__tools">
                    <details>
                      <summary>
                        {it.calls.length} tool call{it.calls.length === 1 ? '' : 's'} · {toolsLine(it.calls)}
                      </summary>
                      <ul>
                        {it.calls.map((c, i) => (
                          <li key={i}>
                            <span className="cohorte-output__tool">{c.name}</span> {c.summary}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                );
              case 'result':
                return (
                  <li key={it.key} className="cohorte-output__result">
                    {it.asked ? 'Paused to ask you' : it.ok ? 'Turn finished' : 'Turn ended with an error'}
                    {it.costUsd != null && ` · ${costLabel(it.costUsd)}`}
                    {it.at > 0 && ` · ${clock(new Date(it.at).toISOString(), now)}`}
                  </li>
                );
            }
          })}
        </ol>
      )}
    </section>
  );
}
