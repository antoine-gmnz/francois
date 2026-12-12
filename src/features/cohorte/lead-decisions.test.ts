import { describe, expect, it } from 'vitest';
import type { CohorteDecision } from '../../../contract/cohorte-native-v4';
import { feature } from './cohorte.testutil';
import { leadDecisions, sourceTag, sourceTitle } from './lead-decisions';

const AT = new Date(2026, 11, 12, 17, 5).toISOString();
const NOW = new Date(2026, 11, 12, 18, 0).getTime();
const d = (over: Partial<CohorteDecision> = {}): CohorteDecision => ({ stage: '', question: 'Which scheduler?', chosen: 'node-cron', by: 'decider', rationale: null, at: AT, ...over });

describe('leadDecisions (CL-7 FR-12)', () => {
  it('keeps what was settled while framing: not a checkpoint answer, not a later run', () => {
    const f = feature({
      stages: [
        { stage: 'lead', model: null, status: 'done', costUsd: null, startedAt: null, endedAt: null, note: null },
        { stage: 'build', model: null, status: 'done', costUsd: null, startedAt: null, endedAt: null, note: null },
      ],
      decisions: [d(), d({ stage: 'lead' }), d({ stage: 'cp1', chosen: 'correct', by: 'remote' }), d({ stage: 'CP2' }), d({ stage: 'build' })],
    });
    expect(leadDecisions(f).map((x) => x.stage)).toEqual(['', 'lead']);
    expect(leadDecisions(feature())).toEqual([]);
  });
});

describe('sourceTag (FR-13)', () => {
  it('names the source, else who decided', () => {
    expect(sourceTag(d({ source: { kind: 'spec', ref: '§5', quote: null } }), NOW)).toBe('spec §5');
    expect(sourceTag(d({ source: { kind: 'recommendation', ref: null, quote: null } }), NOW)).toBe('recommendation');
    expect(sourceTag(d(), NOW)).toBe('decider');
    expect(sourceTag(d({ source: { kind: 'none', ref: null, quote: null } }), NOW)).toBe('decider');
  });

  it('says you, and when, for a person', () => {
    // `remote` is the person too: an answer given from another process (the page, a relay)
    for (const by of ['human', 'remote', 'ui']) expect(sourceTag(d({ by }), NOW)).toMatch(/^you, .*05/);
    expect(sourceTag(d({ source: { kind: 'human', ref: null, quote: null } }), NOW)).toMatch(/^you, /);
    expect(sourceTag(d({ by: 'human', at: '' }), NOW)).toBe('you');
  });

  it('gives the quote and the rationale as a tooltip', () => {
    expect(sourceTitle(d({ source: { kind: 'spec', ref: '§5', quote: 'zod everywhere' }, rationale: 'the spec says zod' }))).toBe('“zod everywhere”\nthe spec says zod');
    expect(sourceTitle(d())).toBeUndefined();
  });
});
