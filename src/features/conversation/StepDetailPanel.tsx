// FRAN-46 (TC-5, Figma "Step thread" diff + motion spec "Expand / collapse"):
// an open step is ONE surface — a --bg-card block, no border, no header strip,
// no OUTPUT band. What reads inline is the change itself: the diff of an edit,
// the `$` line and output of a command, the output of anything else. The
// record's metadata (tool, cwd, runtime, output totals, raw input) is still
// one keypress away behind "Inspect" — command-inspect's "what actually ran" —
// on the same surface. The wall clock and duration moved to the step row's
// tooltip (Block.tsx). A non-clean outcome (`exit 1`, `failed`) stays inline
// in its danger colour: an error is a state, and states keep their colour.
//
// Pure DOM assembly; every decision it renders is computed by ./step-detail
// (unit-tested there). Mounted by ToolRow, which owns the fetch/open/loading
// state — this component only ever sees a resolved `StepDetail`.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, SquareTerminal } from 'lucide-react';
import type { SessionId } from '../../../contract/common';
import type { StepDetail, StepOutput } from '../../../contract/command-inspect';
import { shellEnsure, shellWrite } from '../../lib/api';
import { useMounted } from '../../lib/hooks/useMounted';
import { parseAnsi } from './ansi';
import {
  editDiffBody,
  numberDiffLines,
  stepHeaderGroups,
  stepOutcome,
  stepOutputFooter,
  stepOutputTotals,
  type NumberedDiffLine,
  type StepHeaderSegment,
  visibleStepOutputLines,
} from './step-detail';
import {
  claudeEditDiffLines,
  highlightJson,
  highlightShell,
  isUnifiedDiff,
  tokenizeUnifiedDiff,
  type SyntaxToken,
} from './step-syntax';

export interface StepDetailPanelProps {
  detail: StepDetail;
  sessionId: SessionId;
  /** command-inspect FR-16: switches THIS pane's main tab to SHELL — see ConversationView. */
  onOpenShell?: () => void;
}

export default function StepDetailPanel({ detail, sessionId, onOpenShell }: StepDetailPanelProps) {
  const [inspecting, setInspecting] = useState(false);
  const { body } = detail;
  const editDiff = useMemo(
    () => (body.kind === 'generic' ? claudeEditDiffLines(detail.tool, body.inputJson) : null),
    [body, detail.tool],
  );
  const outcome = stepOutcome(detail);
  return (
    <div className="step-detail">
      {body.kind === 'command' ? (
        <>
          <CommandLine
            command={body.command.command}
            prompt={detail.tool.toLowerCase() === 'powershell' ? 'PS>' : '$'}
            sessionId={sessionId}
            onOpenShell={onOpenShell}
          />
          <OutputBand output={body.output} />
        </>
      ) : editDiff !== null ? (
        <DiffText lines={editDiffBody(editDiff)} />
      ) : body.output.text !== '' ? (
        <OutputBand output={body.output} />
      ) : (
        <JsonInput json={body.inputJson} />
      )}
      {outcome && <div className="step-detail__outcome">{outcome}</div>}
      {inspecting && <InspectRecord detail={detail} showsEditDiff={editDiff !== null} />}
      <div className="step-detail__foot">
        <button
          type="button"
          className="step-detail__inspect"
          aria-expanded={inspecting}
          onClick={() => setInspecting((v) => !v)}
        >
          {inspecting ? 'Hide record' : 'Inspect'}
        </button>
      </div>
    </div>
  );
}

/**
 * command-inspect, behind "Inspect": everything the retired header and OUTPUT
 * strip used to carry — tool · description · cwd · runtime, the output totals —
 * plus what the calm view leaves out for its kind of step: the raw input of a
 * generic step, the output of an edit (whose diff is the inline read).
 */
function InspectRecord({ detail, showsEditDiff }: { detail: StepDetail; showsEditDiff: boolean }) {
  const { left } = stepHeaderGroups(detail);
  const { body } = detail;
  return (
    <div className="step-detail__record">
      <div className="step-detail__meta">
        <Segments segments={left} />
        {body.output.text !== '' && (
          <>
            <span className="step-detail__meta-sep"> · </span>
            <span>{stepOutputTotals(body.output)}</span>
          </>
        )}
      </div>
      {body.kind === 'generic' && (
        <>
          {(showsEditDiff || body.output.text !== '') && <JsonInput json={body.inputJson} />}
          {showsEditDiff && <OutputBand output={body.output} />}
        </>
      )}
    </div>
  );
}

function Segments({ segments }: { segments: StepHeaderSegment[] }) {
  return (
    <>
      {segments.map((seg, i) => (
        <span key={`${seg.tone}:${seg.text}`}>
          {i > 0 && <span className="step-detail__meta-sep"> · </span>}
          <span className={`step-detail__meta-seg step-detail__meta-seg--${seg.tone}`}>{seg.text}</span>
        </span>
      ))}
    </>
  );
}

/** Lossless coloured tokens (./step-syntax) — index-keyed, a line is positional. */
function SyntaxText({ tokens }: { tokens: SyntaxToken[] }) {
  return (
    <>
      {tokens.map((t, i) =>
        t.tone === 'plain' ? t.text : (
          <span key={i} className={`syn syn--${t.tone}`}>
            {t.text}
          </span>
        ),
      )}
    </>
  );
}

function JsonInput({ json }: { json: string }) {
  const tokens = useMemo(() => highlightJson(json), [json]);
  return (
    <pre className="step-detail__json">
      <SyntaxText tokens={tokens} />
    </pre>
  );
}

function CommandLine({
  command,
  prompt,
  sessionId,
  onOpenShell,
}: {
  command: string;
  prompt: string;
  sessionId: SessionId;
  onOpenShell?: () => void;
}) {
  const tokens = useMemo(() => highlightShell(command), [command]);
  const [copied, setCopied] = useState(false);
  const [shellError, setShellError] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();
  const mounted = useMounted();

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      if (!mounted.current) return;
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        if (mounted.current) setCopied(false);
      }, 1200);
    } catch {
      /* clipboard denied — the command is on screen to copy by hand */
    }
  }

  // FR-16: switches THIS pane's main tab to SHELL (onOpenShell, threaded down
  // from ConversationView — command-inspect round-2 fix: a global
  // setFocusedPane('main')/setMainTab('shell') always targeted pane 0), ensures
  // a shell for the session, and writes the command with NO trailing newline —
  // never executes it (edge case table: shellEnsure's own error, e.g. the
  // shell cap, surfaces here rather than a toast).
  async function openInShell() {
    setShellError(null);
    onOpenShell?.();
    const ensured = await shellEnsure({ owner: { kind: 'session', sessionId } });
    if (!mounted.current) return;
    if (!ensured.ok) {
      setShellError(ensured.error.message);
      return;
    }
    const written = await shellWrite(ensured.data.shellId, command);
    if (!mounted.current) return;
    if (!written.ok) setShellError(written.error.message);
  }

  return (
    <div className="step-detail__cmd">
      <span className="step-detail__prompt" aria-hidden="true">
        {prompt}
      </span>
      <pre className="step-detail__cmd-line">
        <SyntaxText tokens={tokens} />
      </pre>
      <span className="step-detail__actions">
        <button
          type="button"
          className={`step-detail__action${copied ? ' step-detail__action--done' : ''}`}
          onClick={() => void copy()}
          title="Copy command"
          aria-label={copied ? 'Copied' : 'Copy command'}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        <button type="button" className="step-detail__action" onClick={() => void openInShell()} title="Paste into shell (not run)" aria-label="Paste into shell">
          <SquareTerminal size={13} />
        </button>
      </span>
      {shellError && <div className="step-detail__error">{shellError}</div>}
    </div>
  );
}

/**
 * Captured output, rendered the way a terminal would render it: the escape
 * sequences in the bytes become colour instead of `←[0;32m` litter, and the
 * indentation survives because the band is `pre` with an 8-column tab stop
 * (conversation.css). The parse is memoised on the text — `show all` swaps a
 * 15-line slice for a whole 64 KB capture, and re-parsing that on an unrelated
 * re-render is the kind of cost the transcript's hot path exists to avoid.
 *
 * `style` is per CLAUDE.md's runtime-value exception: 256-colour and truecolour
 * spans carry a colour computed from the bytes, which no class can name.
 */
function AnsiText({ text }: { text: string }) {
  const spans = useMemo(() => parseAnsi(text), [text]);
  return (
    <pre className="step-detail__output-body">
      {spans.map((s, i) => (
        <span key={i} className={s.className || undefined} style={s.color || s.background ? { color: s.color, background: s.background } : undefined}>
          {s.text}
        </span>
      ))}
    </pre>
  );
}

/**
 * An inline diff (Figma "Diff"): numbers in --text-faint, removed lines on
 * --tint-danger, added on --tint-success, the `+`/`-` column dropped because
 * the tint already says it. A Codex `Edit`'s output is a real unified diff —
 * ./step-syntax's isUnifiedDiff sniffs the WHOLE capture (the tail-biased
 * `show all` slice can drop the `--- `/`+++ ` headers off the top) — and is
 * numbered off its hunk headers; a Claude edit's fragments carry no file line
 * numbers, so its gutter is simply absent rather than invented.
 */
function DiffText({ lines }: { lines: NumberedDiffLine[] }) {
  const numbered = lines.some((l) => l.no !== undefined);
  return (
    <div className={'step-detail__diff' + (numbered ? ' step-detail__diff--numbered' : '')}>
      {lines.map((l, i) => (
        <div key={i} className={`step-detail__diff-line step-detail__diff-line--${l.kind}`}>
          {numbered && <span className="step-detail__diff-no">{l.no ?? ''}</span>}
          <span className="step-detail__diff-text">{l.text}</span>
        </div>
      ))}
    </div>
  );
}

function OutputDiff({ text }: { text: string }) {
  const lines = useMemo(() => numberDiffLines(tokenizeUnifiedDiff(text)), [text]);
  return <DiffText lines={lines} />;
}

/** Captured output, straight onto the surface — no strip above it. A fold
 *  footer still says when lines are hidden or were dropped at capture. */
function OutputBand({ output }: { output: StepOutput }) {
  const [showAll, setShowAll] = useState(false);
  if (output.text === '') return null;
  const footer = stepOutputFooter(output, showAll);
  const lines = visibleStepOutputLines(output, showAll);
  const isDiff = isUnifiedDiff(output.text);
  return (
    <div className="step-detail__output">
      {isDiff ? <OutputDiff text={lines.join('\n')} /> : <AnsiText text={lines.join('\n')} />}
      {footer && (
        <div className="step-detail__fold">
          <span>{footer.kind === 'folded' ? `${footer.count} earlier lines folded` : `${footer.count} lines dropped at capture`}</span>
          {footer.showAllLink && (
            <button type="button" className="step-detail__show-all" onClick={() => setShowAll(true)}>
              show all
            </button>
          )}
        </div>
      )}
    </div>
  );
}
