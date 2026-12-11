// What a NEEDS YOU row says when there is nothing to answer inline. A question quotes itself behind
// a violet rule, on two lines at most; a failure or any other note takes one line.

import './roster.css';

export function AttentionNote({ text, kind }: { text: string; kind: 'question' | 'danger' | 'note' }): JSX.Element {
  if (kind === 'question') {
    return (
      <div className="roster-row__quote" title={text}>
        <span>{text}</span>
      </div>
    );
  }
  return (
    <div className={kind === 'danger' ? 'roster-row__note roster-row__note--danger truncate' : 'roster-row__note truncate'} title={text}>
      {text}
    </div>
  );
}
