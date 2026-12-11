// The session panel's Changes section — redesign "Graphite & Signal", Figma
// "Session panel" (130:378), tab Changes. The working tree as a folder tree (the
// diff-navigator tree helpers, reused), a `+97 −31 in 7 files` summary with
// fold-all, filter and refresh, and a footer carrying the context meter and `Review N
// files`. Clicking a file opens the DIFF tab on that file (diff-focus.ts).
//
// Above the footer, SessionPullCard surfaces the PR open on the session's
// branch (status, merge, links) — owned by features/github.
//
// Read-only on purpose: staging and committing stay in the DIFF tab, where the
// hunks are in front of you. `Create PR` is the exception that proves it — it
// touches nothing itself, it asks the agent to (create-pr.ts).

import { useMemo, useState, type MouseEvent } from 'react';
import { editorOpenTarget } from '../../lib/api';
import { isOpenModifier } from '../../lib/open-target';
import { requestReveal } from '../../lib/transcriptReveal';
import type { SessionMeta } from '../../../contract/common';
import type { DiffFileSummary } from '../../../contract/diff-view';
import type { SessionPanelSectionProps } from '../../app/session-panel/sections';
import { SessionPullCard } from '../github/SessionPullCard';
import { useStore } from '../../lib/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { MeterRow, SidePanelBody, SidePanelEmpty, SidePanelFooter } from '../../ui/SidePanel';
import './changes-section.css';
import { useRepositoryInfo } from '../../lib/hooks/useRepositoryInfo';
import { repositoryLabels } from '../../lib/repository-provider';
import { createPrAvailability, requestCreatePr } from './create-pr';
import { requestDiffFile } from './diff-focus';
import { buildDiffTree, flattenVisibleRows, type DiffTreeNode } from './diff-tree';
import { diffStat, FILE_STATUS } from './file-status';
import { useDiffSummary } from './useDiffSummary';

/** The tab's compact figure: the uncommitted-file count the fleet sync already keeps live. */
export function ChangesBadge({ session }: { session: SessionMeta }) {
  const count = useStore((s) => s.derived.get(session.id)?.fileCount ?? null);
  return count && count > 0 ? <>{count}</> : null;
}

function folderKeys(nodes: DiffTreeNode[]): string[] {
  return nodes.flatMap((n) => (n.kind === 'folder' ? [n.key, ...folderKeys(n.children)] : []));
}

export default function ChangesSection({ session, context }: SessionPanelSectionProps) {
  const repo = useRepositoryInfo(session.cwd);
  const requestLabels = repositoryLabels(repo ? repo.provider : 'unknown');
  const { summary, error, refresh, refreshing } = useDiffSummary(session.id);
  const setMainTab = useStore((s) => s.setMainTab);
  const setFocusedPane = useStore((s) => s.setFocusedPane);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState<string | null>(null);
  const [sendingPr, setSendingPr] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const prState = createPrAvailability(session);

  const files = useMemo(() => summary?.files ?? [], [summary]);
  const tree = useMemo(() => buildDiffTree(files), [files]);
  const rows = useMemo(() => flattenVisibleRows(tree, folded, filter ?? ''), [tree, folded, filter]);
  const allFolders = useMemo(() => folderKeys(tree), [tree]);
  const anyOpen = allFolders.some((k) => !folded.has(k));
  const notRepo = error?.code === 'NOT_A_GIT_REPO';

  const openDiff = (path?: string) => {
    if (path) requestDiffFile(session.id, path);
    setFocusedPane('main');
    setMainTab('diff');
  };

  const toggleFolder = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <>
      {!notRepo && (
        <div className="changes-section__summary">
          {summary && files.length > 0 && (
            <>
              <span className="changes-section__totals">
                <span className="changes-section__add">+{summary.totalAdd}</span>
                <span className="changes-section__del"> −{summary.totalDel}</span>
              </span>
              <span className="changes-section__files">
                in {files.length} {files.length === 1 ? 'file' : 'files'}
              </span>
            </>
          )}
          <span className="changes-section__spacer" />
          {files.length > 0 && (
            <>
              <IconButton size={24} title={anyOpen ? 'Collapse all folders' : 'Expand all folders'} onClick={() => setFolded(anyOpen ? new Set(allFolders) : new Set())}>
                <Icon name={anyOpen ? 'chevron-down' : 'chevron-right'} size={12} />
              </IconButton>
              <IconButton size={24} on={filter !== null} title="Filter files" onClick={() => setFilter(filter === null ? '' : null)}>
                <Icon name="search" size={12} />
              </IconButton>
            </>
          )}
          <IconButton size={24} title="Refresh git status" aria-busy={refreshing} disabled={refreshing} onClick={refresh}>
            <Icon name="refresh" size={12} className={refreshing ? 'changes-section__refresh--spinning' : undefined} />
          </IconButton>
        </div>
      )}
      {filter !== null && (
        <div className="changes-section__filter">
          <input
            autoFocus
            className="changes-section__filter-input"
            placeholder="Filter files"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFilter(null);
            }}
          />
        </div>
      )}

      <SidePanelBody className="changes-section__tree">
        {openError && <div role="status">{openError}</div>}
        {notRepo ? (
          <SidePanelEmpty>Not a git repository — nothing to track here.</SidePanelEmpty>
        ) : error ? (
          <SidePanelEmpty>Could not read the working tree: {error.message}</SidePanelEmpty>
        ) : summary === null ? null : files.length === 0 ? (
          <SidePanelEmpty>No uncommitted changes.</SidePanelEmpty>
        ) : (
          rows.map((row) =>
            row.node.kind === 'folder' ? (
              <FolderRow key={row.key} label={row.node.label} depth={row.depth} expanded={row.expanded} onToggle={() => toggleFolder(row.key)} />
            ) : (
              <FileRow key={row.key} file={row.node.file} depth={row.depth} onOpen={(e) => {
                if (isOpenModifier(e)) {
                  // FRAN-62: the transcript also unfolds the step that last touched the file.
                  requestReveal(session.id, { kind: 'path', path: row.key });
                  void editorOpenTarget({ sessionId: session.id, target: row.key })
                    .then(res => setOpenError(res.ok ? null : res.error.message))
                    .catch(err => setOpenError(`Could not open file: ${String(err)}`));
                } else openDiff(row.key);
              }} />
            ),
          )
        )}
      </SidePanelBody>

      <SessionPullCard session={session} />

      <SidePanelFooter>
        {context && <MeterRow label="Context" fraction={context.fraction} figure={context.figure} />}
        {!notRepo && (
          <div className="changes-section__actions">
            {files.length > 0 && (
              <Button title="Open the Changes view · d" onClick={() => openDiff()}>
                Review {files.length} {files.length === 1 ? 'file' : 'files'}
              </Button>
            )}
            <Button
              busy={sendingPr}
              disabled={!prState.available}
              title={prState.reason ?? `Ask the agent to commit, push and open a ${requestLabels.request.toLowerCase()}`}
              onClick={() => {
                setSendingPr(true);
                void requestCreatePr(session.id).then(ok => {
                  if (!ok) setOpenError('Could not create a request. Check the repository remote and CLI authentication.');
                }).finally(() => setSendingPr(false));
              }}
            >
              Create {repo ? requestLabels.shortRequest : 'request'}
            </Button>
          </div>
        )}
      </SidePanelFooter>
    </>
  );
}

// Indent: a folder at depth d sits at 8 + 14d px; its files one step further in,
// matching the drawing (folders 8 / 22, files 38).
function FolderRow({ label, depth, expanded, onToggle }: { label: string; depth: number; expanded: boolean; onToggle: () => void }) {
  return (
    <div
      role="treeitem"
      aria-expanded={expanded}
      className={`changes-section__row changes-section__row--folder changes-section__row--d${Math.min(depth, 6)}`}
      onClick={onToggle}
      title={label}
    >
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={10} />
      <Icon name="folder" size={13} />
      <span className="changes-section__folder-name truncate">{label}</span>
    </div>
  );
}

function FileRow({ file, depth, onOpen }: { file: DiffFileSummary; depth: number; onOpen: (e: MouseEvent<HTMLDivElement>) => void }) {
  const status = FILE_STATUS[file.status] ?? FILE_STATUS.modified;
  return (
    <div
      role="treeitem"
      className={`changes-section__row changes-section__row--file changes-section__row--d${Math.min(depth, 6)}`}
      onClick={onOpen}
      title={`${file.path} — open in Changes · Ctrl/Cmd + click to open in IDE`}
    >
      <span className={`changes-section__status changes-section__status--${status.tone}`}>{status.ch}</span>
      <span className="changes-section__file-name truncate">{file.name}</span>
      <span className="changes-section__spacer" />
      <span className="changes-section__stat">{diffStat(file.additions, file.deletions)}</span>
    </div>
  );
}
