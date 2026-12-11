// The roster's body — state bands in a fixed order (NEEDS YOU · RUNNING · IDLE · ARCHIVED), group
// tiers inside a band, then the rows. FRAN-63, Figma S2/S3 (417:42893, 417:44026): what waits on you
// is a tinted card, what runs moves, what is settled is one line and folds past five.
//
// This file only walks the model — bands from state-groups.ts, trees from orchestrator-placement.ts,
// folds from idle-fold.ts. `RowList` paints a list in the order `listCursorRows` walks it, and the
// cursor is matched by row ID, so the painter keeps no index of its own to drift.

import type { SessionMeta } from '../../../contract/common';
import { ProjectTile } from '../../ui/ProjectTile';
import { Tag } from '../../ui/Tag';
import { openFeature } from '../cohorte/actions';
import type { CohorteRosterAsk } from '../cohorte/linkage';
import type { RosterGroupTier } from './group-tier';
import { foldRange, type RosterFold } from './idle-fold';
import type { RosterRowContext } from './roster-context';
import { RosterRow } from './RosterRow';
import { orphanRowId, type RosterList, type RosterStateNode, type SessionState } from './state-groups';
import './roster.css';

export interface StateRosterBodyProps {
  nodes: readonly RosterStateNode[];
  collapsed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** roster-group-tier FR-9/FR-10: independent of `collapsed`, its own slot space. */
  collapsedTiers: ReadonlySet<string>;
  onToggleTier: (key: string) => void;
  onToggleFold: (id: string) => void;
  ctx: RosterRowContext;
}

export function StateRosterBody({ nodes, collapsed, onToggle, collapsedTiers, onToggleTier, onToggleFold, ctx }: StateRosterBodyProps): JSX.Element {
  const { orphans } = ctx.cohorte;
  const hasAttention = nodes.some((n) => n.state === 'attention');
  // cohorte-native-v4 FR-35: waiting features with no linked session lead NEEDS YOU — under a
  // heading of their own when no session is in it.
  const orphanRows = orphans.map((o) => <OrphanRow key={orphanRowId(o)} orphan={o} ctx={ctx} />);

  return (
    <>
      {orphans.length > 0 && !hasAttention && (
        <div className="roster-state" data-band="attention">
          <div className="roster-state__head roster-state__head--attention">
            <span className="roster-state__label">needs you</span>
            <span className="roster-state__count">{orphans.length}</span>
          </div>
          {orphanRows}
        </div>
      )}
      {nodes.map((node) => {
        const isCollapsed = collapsed.has(node.key);
        const count = node.count + (node.state === 'attention' ? orphans.length : 0);
        return (
          <div key={node.key} className="roster-state" data-band={node.state}>
            <StateHeading node={node} count={count} collapsed={isCollapsed} onToggle={() => onToggle(node.key)} />
            {!isCollapsed && node.state === 'attention' && orphanRows}
            {!isCollapsed &&
              (node.tiers ? (
                node.tiers.map((tier) => {
                  const tierCollapsed = collapsedTiers.has(tier.key);
                  return (
                    <div key={tier.key} className="roster-group">
                      <GroupHeading tier={tier} count={tier.sessions.length + (tier.fold?.hidden.length ?? 0)} collapsed={tierCollapsed} onToggle={() => onToggleTier(tier.key)} />
                      {!tierCollapsed && <RowList list={tier} state={node.state} onToggleFold={onToggleFold} ctx={ctx} />}
                    </div>
                  );
                })
              ) : (
                <RowList list={node} state={node.state} onToggleFold={onToggleFold} ctx={ctx} />
              ))}
          </div>
        );
      })}
    </>
  );
}

/** Rows, then the fold, then what it opened — `listCursorRows`'s order. */
function RowList({ list, state, onToggleFold, ctx }: { list: RosterList; state: SessionState; onToggleFold: (id: string) => void; ctx: RosterRowContext }) {
  const row = (session: SessionMeta) => <RosterRow key={session.id} session={session} state={state} ctx={ctx} />;
  return (
    <>
      {list.sessions.map(row)}
      {list.fold && <FoldRow fold={list.fold} ctx={ctx} onToggle={onToggleFold} />}
      {list.fold?.open && list.fold.hidden.map(row)}
    </>
  );
}

/** FRAN-69: `9 older · 3d – 3w` behind a small stack of the tiles it hides. Opens in place. */
function FoldRow({ fold, ctx, onToggle }: { fold: RosterFold; ctx: RosterRowContext; onToggle: (id: string) => void }) {
  return (
    <div className="roster-row-wrap">
      <div
        className={ctx.cursorId === fold.id ? 'roster-fold roster-fold--cursor' : 'roster-fold'}
        role="button"
        aria-expanded={fold.open}
        title={fold.open ? 'Fold the older sessions' : 'Show the older sessions'}
        onClick={() => onToggle(fold.id)}
      >
        <span className="roster-fold__stack" aria-hidden>
          {fold.hidden.slice(0, 3).map((s) => (
            <ProjectTile key={s.id} {...ctx.tileOf(s)} monogram="" />
          ))}
        </span>
        <span className="roster-fold__label truncate">{fold.hidden.length} older</span>
        <span className="roster-fold__range">{foldRange(fold.hidden, ctx.now)}</span>
      </div>
    </div>
  );
}

/** A waiting Cohorte feature with no session. No inline answer: it needs text or a typed
 *  confirmation, so the row opens the feature. */
function OrphanRow({ orphan, ctx }: { orphan: CohorteRosterAsk; ctx: RosterRowContext }) {
  const cursor = ctx.cursorId === orphanRowId(orphan);
  const open = () => openFeature(orphan.root, orphan.ticket);
  return (
    <div className="roster-row-wrap">
      <div
        className={cursor ? 'roster-row roster-row--attention roster-row--cursor' : 'roster-row roster-row--attention'}
        role="button"
        tabIndex={0}
        title={orphan.root}
        aria-label={`Cohorte ${orphan.ticket}: ${orphan.line}`}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          // The roster's own Enter handler listens on window — keep it from acting twice.
          e.preventDefault();
          e.stopPropagation();
          open();
        }}
      >
        <ProjectTile {...ctx.tileOfRoot(orphan.root)} state="approval" />
        <div className="roster-row__body">
          <div className="roster-row__head">
            <div className="roster-row__title">
              <span className="roster-row__name roster-row__name--strong truncate">Cohorte</span>
            </div>
            <Tag title="Cohorte feature">{orphan.ticket}</Tag>
          </div>
          <div className="roster-row__note truncate" title={orphan.line}>
            {orphan.line}
          </div>
        </div>
      </div>
    </div>
  );
}

/** roster-group-tier FR-15/FR-16/FR-19: a thin, neutral row — caret, group
 *  name, count. The state heading above it already owns the colour. */
function GroupHeading({ tier, count, collapsed, onToggle }: { tier: RosterGroupTier; count: number; collapsed: boolean; onToggle: () => void }) {
  return (
    <div className="roster-group__head" role="button" aria-expanded={!collapsed} onClick={onToggle}>
      <span className="roster-state__caret">{collapsed ? '▸' : '▾'}</span>
      <span className="roster-group__label">{tier.label}</span>
      <span className="roster-state__count">{count}</span>
    </div>
  );
}

/** The group label (Graphite/Label). NEEDS YOU is violet and RUNNING cyan; the settled bands stay
 *  faint. Collapsed, it grows a caret so the fold is visible. */
function StateHeading({ node, count, collapsed, onToggle }: { node: RosterStateNode; count: number; collapsed: boolean; onToggle: () => void }) {
  return (
    <div
      className={`roster-state__head roster-state__head--${node.state}`}
      role="button"
      aria-expanded={!collapsed}
      title={collapsed ? 'expand' : 'collapse'}
      onClick={onToggle}
    >
      {collapsed && <span className="roster-state__caret">▸</span>}
      <span className="roster-state__label">{node.label}</span>
      <span className="roster-state__count">{count}</span>
    </div>
  );
}
