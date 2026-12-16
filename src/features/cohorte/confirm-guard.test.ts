// cohorte-native-v4 FR-16 — source-level guard for the confirmation PTY: the
// only write path is `cohorteConfirmInput`, called from `submitTyped`, called
// from the strip's typed-answer field. A new caller, a canned "yes", or a
// second route to the command fails here.

import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.ts'], { query: '?raw', import: 'default', eager: true });

const withMatches = (re: RegExp, exclude: (path: string) => boolean = () => false) =>
  Object.entries(sources)
    .filter(([path]) => !exclude(path))
    .map(([path, text]) => [path, (text.match(re) ?? []).length] as const)
    .filter(([, n]) => n > 0);

describe('the confirmation PTY has exactly one write path (FR-16)', () => {
  it('the API wrapper is called from exactly one place: confirm-input.ts', () => {
    expect(withMatches(/cohorteConfirmInput\s*\(/g, (p) => p === '/src/lib/api.ts')).toEqual([['/src/features/cohorte/confirm-input.ts', 1]]);
  });

  it('the IPC command name appears only in the API module', () => {
    expect(withMatches(/cohorte_confirm_input/g).map(([p]) => p)).toEqual(['/src/lib/api.ts']);
  });

  it('submitTyped is called from exactly one place: the strip, on a typed Enter', () => {
    const callers = withMatches(/\bsubmitTyped\s*\(/g, (p) => p === '/src/features/cohorte/confirm-input.ts');
    expect(callers).toEqual([['/src/features/cohorte/ConfirmStrip.tsx', 1]]);
    const strip = sources['/src/features/cohorte/ConfirmStrip.tsx'];
    // the value is the field's own state, as typed; a held key and an IME composition never submit
    expect(strip).toMatch(/const text = typed;/);
    expect(strip).toMatch(/submitTyped\(root, confirm\.confirmId, text\)/);
    expect(strip).toMatch(/e\.repeat/);
    expect(strip).toMatch(/isComposing/);
    // typed text lives in component state, never in the reply drafts
    expect(strip).not.toMatch(/setDraft/);
  });

  it('no source carries a canned answer to a confirmation prompt', () => {
    // quoted literals only (comments say `yes` in backticks); scoped to the Cohorte surface and its API
    expect(withMatches(/['"]yes['"]/gi, (p) => !p.startsWith('/src/features/cohorte/') && p !== '/src/lib/api.ts' && p !== '/src/lib/cohorteStore.ts')).toEqual([]);
  });

  it('the CP0 sitting of an epic opens confirmations and never answers one (jira-epic-cohorte FR-38)', () => {
    const sitting = ['/src/lib/cp0-sitting.ts', '/src/lib/cp0SittingStore.ts', '/src/app/useCp0Sitting.ts', '/src/app/EpicCp0Sitting.tsx'];
    for (const path of sitting) {
      const text = sources[path];
      expect(text, path).toBeDefined();
      expect(text, path).not.toMatch(/submitTyped|cohorteConfirmInput|cohorte_confirm_input|markSubmitted/);
      expect(text, path).not.toMatch(/['"`]yes['"`]/i);
    }
    // the only thing it hands the strip is a root and words; the strip's field stays the only input
    expect(sources['/src/app/EpicCp0Sitting.tsx']).toMatch(/<ConfirmStrip root=\{stripRoot\} cancelLabel="Stop here" escHint="Esc stops here\." \/>/);
  });

  it('a new confirmation on a root starts from an empty field', () => {
    const strip = sources['/src/features/cohorte/ConfirmStrip.tsx'];
    expect(strip).toMatch(/if \(typedFor !== confirm\?\.confirmId\) \{[\s\S]*?setTyped\(''\);/);
  });

  it('the demo backend does not script the input command', () => {
    expect(sources['/src/demo/demo.ts']).not.toMatch(/case 'cohorte_confirm_input'/);
  });
});
