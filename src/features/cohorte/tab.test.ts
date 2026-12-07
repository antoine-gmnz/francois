import { describe, expect, it } from 'vitest';
import { cohorteTabId, isCohorteTab, parseCohorteTab } from './tab';

describe('cohorte tab ids', () => {
  it('builds the list and feature ids', () => {
    expect(cohorteTabId('/repo/orbit')).toBe('cohorte:/repo/orbit');
    expect(cohorteTabId('/repo/orbit', 'T-42')).toBe('cohorte:/repo/orbit/T-42');
  });

  it('recognises only an absolute root after the prefix', () => {
    expect(isCohorteTab('cohorte:/repo/orbit')).toBe(true);
    expect(isCohorteTab('cohorte:C:\\work\\orbit')).toBe(true);
    expect(isCohorteTab('cohorte:~/code/orbit')).toBe(true); // the demo fleet's home-relative roots
    expect(isCohorteTab('cohorte:run_x')).toBe(false);
    expect(isCohorteTab('ext:cohorte')).toBe(false);
  });

  it('splits the ticket against the known roots, longest root first', () => {
    const roots = ['/repo/orbit', '/repo/orbit/sub'];
    expect(parseCohorteTab('cohorte:/repo/orbit', roots)).toEqual({ root: '/repo/orbit', ticket: null });
    expect(parseCohorteTab('cohorte:/repo/orbit/T-42', roots)).toEqual({ root: '/repo/orbit', ticket: 'T-42' });
    expect(parseCohorteTab('cohorte:/repo/orbit/sub', roots)).toEqual({ root: '/repo/orbit/sub', ticket: null });
    expect(parseCohorteTab('cohorte:/repo/orbit/sub/T-1', roots)).toEqual({ root: '/repo/orbit/sub', ticket: 'T-1' });
  });

  it('is null for an unknown root, a nested path or a stale run id', () => {
    expect(parseCohorteTab('cohorte:/elsewhere', ['/repo/orbit'])).toBeNull();
    expect(parseCohorteTab('cohorte:/repo/orbit/a/b', ['/repo/orbit'])).toBeNull();
    expect(parseCohorteTab('cohorte:run_x', ['/repo/orbit'])).toBeNull();
  });
});
