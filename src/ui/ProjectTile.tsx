// FRAN-64 — Figma "Roster Live / Tile" (414:42339): a 24px tile saying WHICH project, with the
// State glyph badged on its corner saying WHAT it is doing. An orchestrator belongs to no project,
// so its tile is the flow glyph on the running tint — violet when it waits on you.

import type { ProjectHue } from '../lib/project-tile';
import { Icon } from './Icon';
import { StateIcon } from './StateIcon';
import type { StateKind } from './state-kind';
import './project-tile.css';

export interface ProjectTileProps {
  monogram: string;
  hue: ProjectHue;
  /** The state badged on the corner. Absent ⇒ the bare tile (the fold's stack). */
  state?: StateKind;
  stateTitle?: string;
  /** A session at rest: the tile steps back, the badge does not. */
  dim?: boolean;
  /** The Done badge grows in once, when a turn has just finished. */
  pop?: boolean;
}

export function ProjectTile({ monogram, hue, state, stateTitle, dim = false, pop = false }: ProjectTileProps): JSX.Element {
  const face = (
    <span className={`project-tile__face project-tile__face--${hue}${dim ? ' project-tile__face--dim' : ''}`} aria-hidden>
      {monogram}
    </span>
  );
  if (!state) return face;
  return (
    <span className="project-tile">
      {face}
      <span className={pop ? 'project-tile__badge project-tile__badge--pop' : 'project-tile__badge'}>
        {/* The live dot fills a 14px box at the size a 12px glyph reads (state-kind.ts). */}
        <StateIcon kind={state} size={state === 'running' ? 14 : 12} title={stateTitle} />
      </span>
    </span>
  );
}

export type FlowTileTone = 'running' | 'attention' | 'idle';

export function FlowTile({ tone }: { tone: FlowTileTone }): JSX.Element {
  return (
    <span className="project-tile" title="Orchestrator" role="img" aria-label="Orchestrator">
      <span className={`project-tile__face project-tile__face--flow-${tone}`}>
        <Icon name="flow" size={14} />
      </span>
    </span>
  );
}
