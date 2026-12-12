// Uncommitted work: five blocks in proportion, then the figures — `▪▪▪▪▪ +97 −31 · 7 files`.

import { diffBlocks, formatLineCount, type WorkLine } from './diff-stat';
import './diff-stat.css';

export function DiffStat({ work }: { work: WorkLine }): JSX.Element {
  return (
    <div className="diff-stat" title={`+${work.added} −${work.deleted} · ${work.note}, uncommitted`}>
      <span className="diff-stat__blocks" aria-hidden>
        {diffBlocks(work.added, work.deleted).map((kind, i) => (
          <i key={i} className={`diff-stat__block diff-stat__block--${kind}`} />
        ))}
      </span>
      <span className="diff-stat__add">+{formatLineCount(work.added)}</span>
      <span className="diff-stat__del">−{formatLineCount(work.deleted)}</span>
      <span className="truncate">· {work.note}</span>
    </div>
  );
}
