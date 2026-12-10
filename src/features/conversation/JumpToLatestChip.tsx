// FR-19 — shown while the transcript is scrolled away from the bottom (not
// pinned); clicking re-pins and scrolls to the latest block.
// FRAN-50 (TC-9): a "↓ N new" pill — N counts the blocks that landed since the
// user scrolled away (./follow-tail), and resets when they are back at the tail.

import { jumpPillLabel } from './follow-tail';

export default function JumpToLatestChip({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="jump-latest" title="Jump to the latest message">
      {jumpPillLabel(count)}
    </button>
  );
}
