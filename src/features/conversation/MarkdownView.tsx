import { createContext, memo, useContext, useMemo, useRef } from 'react';
import { codeTarget } from '../../lib/open-target';
import { TargetLink, TargetText } from '../../ui/TargetText';
import { parseInline, parseMarkdown, type MdBlock, type MdInline, type TableAlign } from './markdown';
import { CodeSpanLink } from './CodeLinks';
import { advanceStreamCuts, initialStreamCuts, streamSegments, streamSplitIndex, type StreamCuts } from './stream-fade';
import './conversation.css';

// Renders the Markdown AST with the terminal palette. The whole app is set in
// Geist Mono, so code is set apart by a panel/background rather than a font
// switch. Modifier-click opens targets externally without navigating the webview.

/** FRAN-50: true inside a streaming reply's live tail — its text leaves render
 *  through StreamText (chunked fade, no autolink until the reply settles). */
const StreamTailContext = createContext(false);

/**
 * FRAN-50: one text leaf of the live tail. Remembers where each flush ended
 * (./stream-fade) so the newest stretch mounts as its own keyed span and plays
 * the `.stream-chunk` fade once. The ref is advanced during render on purpose:
 * `advanceStreamCuts` is idempotent for an unchanged value, so a repeated
 * render (StrictMode) computes the same segments.
 */
function StreamText({ value }: { value: string }) {
  const cuts = useRef<StreamCuts | null>(null);
  cuts.current = cuts.current === null ? initialStreamCuts(value) : advanceStreamCuts(cuts.current, value);
  const { head, chunks } = streamSegments(cuts.current);
  return (
    <>
      {head}
      {chunks.map((c) => (
        <span key={c.start} className="stream-chunk">
          {c.text}
        </span>
      ))}
    </>
  );
}

function Inline({ nodes, autolink = true }: { nodes: MdInline[]; autolink?: boolean }) {
  const streamTail = useContext(StreamTailContext);
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.type) {
          case 'text':
            if (streamTail) {
              return (
                <span key={i}>
                  <StreamText value={n.value} />
                </span>
              );
            }
            return <span key={i}>{autolink ? <TargetText text={n.value} /> : n.value}</span>;
          case 'br':
            return <br key={i} />;
          case 'strong':
            return (
              <strong key={i} className="md-strong">
                <Inline nodes={n.children} autolink={autolink} />
              </strong>
            );
          case 'em':
            return (
              <em key={i} className="md-em">
                <Inline nodes={n.children} autolink={autolink} />
              </em>
            );
          case 'del':
            return (
              <span key={i} className="md-del">
                <Inline nodes={n.children} autolink={autolink} />
              </span>
            );
          case 'code':
            return (
              <code key={i} className="md-code">
                {autolink ? (
                  // code-editor-agents FR-14: a file in the session root opens in the Code tab.
                  <CodeSpanLink
                    text={n.value}
                    fallback={codeTarget(n.value) ? <TargetLink target={n.value}>{n.value}</TargetLink> : <TargetText text={n.value} />}
                  />
                ) : (
                  n.value
                )}
              </code>
            );
          case 'link':
            return (
              <TargetLink key={i} target={n.href}>
                <Inline nodes={n.children} autolink={false} />
              </TargetLink>
            );
        }
      })}
    </>
  );
}

/**
 * One line of markdown's INLINE grammar only — code spans, emphasis, links —
 * with no block structure around it. Exported for the surfaces that render a
 * single provider-authored string in place: a question's own text and its
 * option descriptions (design 13c, where backticks were reaching the screen as
 * literal characters).
 */
export function InlineMarkdown({ text }: { text: string }) {
  const nodes = useMemo(() => parseInline(text), [text]);
  return <Inline nodes={nodes} />;
}

const HEADING_SIZE: Record<number, number> = { 1: 15, 2: 14, 3: 13.5, 4: 13, 5: 12.5, 6: 12.5 };

function BlockView({ block, first }: { block: MdBlock; first: boolean }) {
  const mt = first ? 0 : 8;
  switch (block.type) {
    case 'heading':
      return (
        <div
          className="md-heading"
          style={{
            marginTop: first ? 0 : 12,
            fontSize: HEADING_SIZE[block.level] ?? 12.5,
            letterSpacing: block.level <= 2 ? '0.01em' : undefined,
          }}
        >
          <Inline nodes={block.children} />
        </div>
      );
    case 'paragraph':
      return (
        <div style={{ marginTop: mt }}>
          <Inline nodes={block.children} />
        </div>
      );
    case 'code':
      return (
        <div className="md-code-wrap" style={{ marginTop: mt }}>
          {block.lang && <div className="md-lang-tag">{block.lang}</div>}
          <pre className="md-code-block">
            <code><TargetText text={block.value} /></code>
          </pre>
        </div>
      );
    case 'hr':
      return <div className="md-hr" style={{ marginTop: mt }} />;
    case 'blockquote':
      return (
        <div className="md-blockquote" style={{ marginTop: mt }}>
          <Blocks blocks={block.children} />
        </div>
      );
    case 'list':
      return <ListView block={block} mt={mt} />;
    case 'table':
      return <TableView block={block} mt={mt} />;
  }
}

function ListView({ block, mt }: { block: Extract<MdBlock, { type: 'list' }>; mt: number }) {
  const itemNodes = block.items.map((item, i) => (
    <li key={i} className="md-list-item">
      <Blocks blocks={item} tight />
    </li>
  ));
  return block.ordered ? (
    <ol start={block.start} className="md-list" style={{ marginTop: mt }}>
      {itemNodes}
    </ol>
  ) : (
    <ul className="md-list" style={{ marginTop: mt }}>
      {itemNodes}
    </ul>
  );
}

function align(a: TableAlign): 'left' | 'right' | 'center' {
  return a ?? 'left';
}

function TableView({ block, mt }: { block: Extract<MdBlock, { type: 'table' }>; mt: number }) {
  return (
    <div className="md-table-wrap" style={{ marginTop: mt }}>
      <table className="md-table">
        <thead>
          <tr>
            {block.header.map((h, i) => (
              <th key={i} className="md-cell md-cell--header" style={{ textAlign: align(block.align[i]) }}>
                <Inline nodes={h} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, i) => (
                <td key={i} className="md-cell" style={{ textAlign: align(block.align[i]) }}>
                  <Inline nodes={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// `tight` renders a single-paragraph block inline (no wrapper margin) so list
// items don't get paragraph spacing. `continues` (FRAN-50): these blocks follow
// others in the same body (a streaming tail after its settled half), so even
// the first one takes its normal top margin — the layout matches the settled
// reply's to the pixel, and nothing shifts when the stream ends.
function Blocks({ blocks, tight, continues }: { blocks: MdBlock[]; tight?: boolean; continues?: boolean }) {
  if (tight && blocks.length === 1 && blocks[0].type === 'paragraph') {
    return <Inline nodes={blocks[0].children} />;
  }
  return (
    <>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} first={!continues && i === 0} />
      ))}
    </>
  );
}

/** FRAN-50: the settled half of a streaming body — parsed and rendered once per
 *  new paragraph, since its text only changes when the split moves. */
const SettledBlocks = memo(function SettledBlocks({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <Blocks blocks={blocks} />;
});

/**
 * FRAN-50 (TC-9) — a reply while it streams. The source splits at its last
 * top-level block boundary (./stream-fade): the settled half above is memoised
 * on its own text, so a flush re-parses and re-renders ONLY the tail block in
 * progress — never the whole body (transcript-perf). The tail's text leaves
 * fade their newest chunk in (`.stream-chunk`, 120ms); no caret, no typewriter.
 * Both halves render straight into `.md-root`, with no wrapper, so the settled
 * reply that replaces this when the stream ends lays out identically.
 */
export function StreamingMarkdown({ text }: { text: string }) {
  const split = streamSplitIndex(text);
  const settled = text.slice(0, split);
  const tail = text.slice(split);
  const tailBlocks = useMemo(() => parseMarkdown(tail), [tail]);
  return (
    <div className="md-root md-root--streaming">
      {settled !== '' && <SettledBlocks text={settled} />}
      <StreamTailContext.Provider value>
        <Blocks blocks={tailBlocks} continues={settled !== ''} />
      </StreamTailContext.Provider>
    </div>
  );
}

// The reading body is styled entirely by `.md-root` (and `--streaming`, the
// brighter tone a live reply carries) — never by an inline color. Assistant text
// is mostly bare `text` nodes with no class of their own, so whatever color sits
// on the root is what the whole reply inherits; an inline one would outrank every
// theme rule and leave the light theme reading dark-palette gray on white.
// transcript-perf FR-2: wrapped in React.memo — `text`/`streaming` are the
// only props (both primitives), so the default shallow comparison is exactly
// right: a Markdown body re-parses only when its own text or streaming flag
// actually changed, never because a sibling block streamed.
function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={streaming ? 'md-root md-root--streaming' : 'md-root'}>
      <Blocks blocks={blocks} />
    </div>
  );
}
export default memo(Markdown);
