// FRAN-46 (TC-5): the open step renders as one surface — no header strip, no
// OUTPUT band — with the change itself inline and the record behind Inspect.
// Static markup only: this project's vitest has no DOM, so the panel is
// rendered to a string and read for the pieces the ticket names.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StepDetail, StepOutput } from '../../../contract/command-inspect';
import StepDetailPanel from './StepDetailPanel';

function output(text: string): StepOutput {
  const lines = text === '' ? 0 : text.split('\n').length;
  return { text, totalLines: lines, totalBytes: text.length, droppedLines: 0 };
}

function detail(overrides: Partial<StepDetail>): StepDetail {
  return {
    blockId: 'b1',
    tool: 'Edit',
    cwd: '/repo',
    runtime: 'native',
    startedAt: 0,
    endedAt: 4200,
    isError: false,
    body: { kind: 'generic', inputJson: '{}', output: output('') },
    ...overrides,
  };
}

const render = (d: StepDetail) => renderToStaticMarkup(createElement(StepDetailPanel, { detail: d, sessionId: 's1' }));

describe('StepDetailPanel (FRAN-46)', () => {
  it('renders a Claude edit as its diff alone — no header, no output band, no path line', () => {
    const inputJson = JSON.stringify({ file_path: 'services/billing/src/charge.ts', old_string: 'const a = 1', new_string: 'const a = 2' });
    const html = render(detail({ body: { kind: 'generic', inputJson, output: output('The file has been updated.') } }));
    expect(html).toContain('step-detail__diff-line--remove');
    expect(html).toContain('step-detail__diff-line--add');
    expect(html).not.toContain('step-detail__header');
    expect(html).not.toContain('step-detail__output-strip');
    expect(html).not.toContain('services/billing/src/charge.ts');
    expect(html).not.toContain('The file has been updated.');
    // Fragments carry no file line numbers — no gutter is invented.
    expect(html).not.toContain('step-detail__diff-no');
  });

  it('numbers a unified-diff output off its hunk header', () => {
    const diff = ['--- a/x.ts', '+++ b/x.ts', '@@ -41,2 +41,2 @@', ' keep', '-old', '+new'].join('\n');
    const html = render(detail({ tool: 'Bash', body: { kind: 'command', command: { command: 'git diff' }, output: output(diff) } }));
    expect(html).toContain('<span class="step-detail__diff-no">41</span>');
    expect(html).toContain('<span class="step-detail__diff-no">42</span>');
    expect(html).not.toContain('+++ b/x.ts');
  });

  it('keeps a non-clean outcome inline, in its own state class', () => {
    const html = render(detail({ tool: 'Bash', exitCode: 1, isError: true, body: { kind: 'command', command: { command: 'npm test' }, output: output('boom') } }));
    expect(html).toContain('<div class="step-detail__outcome">exit 1</div>');
  });

  it('offers Inspect as a real, collapsed button', () => {
    const html = render(detail({}));
    expect(html).toMatch(/<button type="button" class="step-detail__inspect" aria-expanded="false">Inspect<\/button>/);
  });
});
