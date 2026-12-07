// cohorte-native-v4 FR-38 — Settings · Cohorte, per project: the detection line,
// `doctor`'s non-ok checks with their fix, the 30-day cost, and the install /
// unsupported-version / not-a-Cohorte-project states.

import { useEffect, useState } from 'react';
import type { ProjectMeta } from '../../../contract/projects';
import { cohorteHealth, cohorteMetrics } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { SettingsCard, SettingsHeader, SettingsNote } from '../../ui/Settings';
import { StatusDot } from '../../ui/StatusDot';
import { INIT_ITEM } from './actions-menu';
import { atOrUnder, runItem } from './menu-run';
import { detectDir, refreshCohorte } from './cohorteFeed';
import { costFigure, detectionLine, healthSummaryLine, INIT_COMMAND, INSTALL_HINT, pageMode, problemChecks, unsupportedLine } from './settings';
import './cohorte.css';

const TONE = { ok: 'var(--state-success)', warn: 'var(--warn)', bad: 'var(--state-danger)', skip: 'var(--state-idle)' } as const;

export default function CohorteSettingsPage({ project }: { project: ProjectMeta | null }): JSX.Element {
  const startDir = project?.root ?? null;
  const detection = useCohorteStore((s) => (startDir ? (s.detections[startDir] ?? null) : null));
  const accounts = useStore((s) => s.accounts);
  const sessions = useStore((s) => s.sessions);
  const lastFocused = useStore((s) => s.lastFocusedSessionId);
  const mode = pageMode(detection);
  const root = detection?.state === 'detected' ? (detection.root ?? null) : null;
  const health = useCohorteStore((s) => (root ? (s.roots[root]?.health ?? null) : null));
  const metrics = useCohorteStore((s) => (root ? (s.roots[root]?.metrics ?? null) : null));
  const [error, setError] = useState<string | null>(null);

  // The account a spawn would use: the most recently focused session of the project, else the project default.
  const focused = sessions.find((s) => s.id === lastFocused && startDir !== null && atOrUnder(s.cwd, startDir));
  const sessionId = focused?.id;
  const accountId = focused?.accountId ?? project?.defaults.accountId ?? null;

  useEffect(() => {
    if (startDir) void detectDir(startDir);
  }, [startDir]);

  // Doctor and metrics are read when the page opens; later doctor runs arrive as `health.changed`.
  useEffect(() => {
    if (!root) return;
    let live = true;
    const unreachable = () => {
      if (live) setError('Could not reach the core.');
    };
    void cohorteHealth({ root, ...(sessionId ? { sessionId } : {}) })
      .then((res) => {
        if (!live) return;
        if (res.ok) useCohorteStore.getState().setHealth(root, res.data);
        else setError(res.error.message);
      })
      .catch(unreachable);
    void cohorteMetrics({ root, ...(sessionId ? { sessionId } : {}) })
      .then((res) => {
        if (live && res.ok) useCohorteStore.getState().setMetrics(root, res.data);
      })
      .catch(unreachable);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-reading on a focus change would respawn doctor
  }, [root]);

  if (!project) {
    return <SettingsHeader crumbs={['Project', 'Cohorte']} title="Cohorte" lede="Select a project to see its Cohorte state." />;
  }

  const accountLabel = accounts.find((a) => a.id === accountId)?.label ?? null;

  const problems = health ? problemChecks(health) : [];
  return (
    <div className="cohorte-settings">
      <SettingsHeader
        crumbs={['Project', 'Cohorte']}
        title="Cohorte"
        lede={detection?.state === 'detected' ? detectionLine(detection, accountLabel) : project.root}
        ledeMono
        action={
          <Button variant="secondary" onClick={() => void refreshCohorte()}>
            Refresh
          </Button>
        }
      />

      {mode === 'loading' && <p className="cohorte-settings__quiet">Looking for Cohorte…</p>}

      {mode === 'cli-missing' && (
        <SettingsCard title="Cohorte is not installed" description="This project uses Cohorte, but the `cohorte` command was not found on your PATH.">
          <code className="cohorte-settings__cmd">{INSTALL_HINT}</code>
        </SettingsCard>
      )}

      {mode === 'cli-incompatible' && detection && <SettingsCard title="Unsupported Cohorte version" description={unsupportedLine(detection)} />}

      {mode === 'not-detected' && (
        <SettingsCard title="Not a Cohorte project" description={`Run ${INIT_COMMAND} in a session to set this project up.`}>
          <Button variant="primary" onClick={() => {
              // The session starts behind this view — leave Settings first, as the Skills entry does.
              const st = useStore.getState();
              st.setProjectsOpen(false);
              st.setAccountsOpen(false);
              void runItem(INIT_ITEM, project.root, { projectId: project.id, accountId: accountId ?? undefined });
            }}>
            Open a session with {INIT_COMMAND}
          </Button>
        </SettingsCard>
      )}

      {mode === 'detected' && (
        <>
          {error && !health && <SettingsNote>Doctor did not answer: {error}</SettingsNote>}
          {health && (
            <section className="cohorte-settings__section" aria-label="Health">
              <h3 className="cohorte-view__sub">Health · {healthSummaryLine(health)}</h3>
              {problems.length === 0 && <p className="cohorte-settings__quiet">Every check passes.</p>}
              {problems.map((c) => (
                <div key={c.id} className="cohorte-check">
                  <StatusDot color={TONE[c.status]} />
                  <div className="cohorte-check__text">
                    <span className="cohorte-check__label">{c.label}</span>
                    <span className="cohorte-check__detail">{c.detail}</span>
                    {c.fix && <code className="cohorte-check__fix">{c.fix}</code>}
                  </div>
                </div>
              ))}
            </section>
          )}
          {metrics && (
            <section className="cohorte-settings__section" aria-label="Cost">
              <h3 className="cohorte-view__sub">Last {metrics.days} days</h3>
              <div className="cohorte-settings__figure">{costFigure(metrics)}</div>
              {metrics.byCommand.map((c) => (
                <div key={c.command} className="cohorte-check__detail">
                  <code>{c.command}</code> · {c.runs} runs · ${c.costUsd.toFixed(2)}
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

