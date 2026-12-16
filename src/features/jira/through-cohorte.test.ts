import { describe, expect, it } from 'vitest';
import type { CohorteActData, CohorteDetection } from '../../../contract/cohorte-native-v4';
import type { Result, SessionMeta } from '../../../contract/common';
import type { CohorteDraftData, JiraCohorteSettings } from '../../../contract/jira-cohorte-bridge';
import { featureState, ticket } from '../cohorte/cohorte.testutil';
import { bridgeOffer, cohorteLine, cohorteReading, cohorteRowLine, filingView, defaultWorkMode, drivesTicket, fileThroughCohorte, filingBlocker, previewRows, pullInstead, type FilingDeps } from './through-cohorte';

const bridge: JiraCohorteSettings = { enabled: true, tables: [], todoCountsAsValidated: true, offerCohorteFirst: true };
const detected: CohorteDetection = { state: 'detected', root: '/orbit', cli: { version: '1.0.1', path: '/bin/cohorte' }, supportedRange: '>=1.0.0 <2.0.0' };

describe('bridgeOffer (FR-1)', () => {
  it('offers Through cohorte only when Jira is ready, the bridge is on and cohorte is detected', () => {
    expect(bridgeOffer('ready', bridge, detected, 'ORB-412')).toEqual({ root: '/orbit', version: '1.0.1' });
    expect(bridgeOffer('no-mapping', bridge, detected, 'ORB-412')).toBeNull();
    expect(bridgeOffer('ready', { ...bridge, enabled: false }, detected, 'ORB-412')).toBeNull();
    expect(bridgeOffer('ready', null, detected, 'ORB-412')).toBeNull();
    expect(bridgeOffer('ready', bridge, undefined, 'ORB-412')).toBeNull();
    // the old package or cohorte ≥ 2 is `cli-incompatible`; missing is `cli-missing` — no section either way.
    expect(bridgeOffer('ready', bridge, { ...detected, state: 'cli-incompatible' }, 'ORB-412')).toBeNull();
    expect(bridgeOffer('ready', bridge, { ...detected, state: 'cli-missing' }, 'ORB-412')).toBeNull();
    expect(bridgeOffer('ready', bridge, detected, `${'A'.repeat(45)}-1`)).toBeNull();
  });

  it('selects Through cohorte first unless Settings says otherwise (FR-23)', () => {
    const offer = bridgeOffer('ready', bridge, detected, 'ORB-412');
    expect(defaultWorkMode(offer, bridge)).toBe('cohorte');
    expect(defaultWorkMode(offer, { ...bridge, offerCohorteFirst: false })).toBe('session');
    expect(defaultWorkMode(null, bridge)).toBe('session');
  });
});

describe('filingView', () => {
  const offer = { root: '/orbit', version: '1.0.1' };
  it('files when offered, unlinked and chosen', () => {
    expect(filingView(offer, null, 'cohorte', false)).toEqual({ filing: true, linked: null });
    expect(filingView(offer, null, 'session', false).filing).toBe(false);
    expect(filingView(null, null, 'cohorte', false).filing).toBe(false);
    expect(filingView(offer, 'L', 'cohorte', false)).toEqual({ filing: false, linked: 'L' });
  });
  it('stays latched while a run is in progress even when the new ticket appears as linked mid-run', () => {
    expect(filingView(offer, 'L', 'cohorte', true)).toEqual({ filing: true, linked: null });
  });
});

describe('cohorteLine (FR-7, Figma 67)', () => {
  it('reads the autopilot round, a merged ticket, and an ask on you', () => {
    const t = ticket({ id: 'orb-398-x', status: 'building', requester: 'Léa M.' });
    const running = featureState({}, { phase: 'autopilot', rounds: 1 }, { drive: { pid: 1, log: '/l', running: true, tail: [] } });
    expect(cohorteLine(t, running)).toEqual({ text: 'cohorte · autopilot · review round 1', tone: 'running' });
    expect(cohorteLine({ ...t, status: 'done' }, featureState({ code: 'none' }, { phase: 'done' }))).toEqual({ text: 'cohorte · done', tone: 'neutral' });
    expect(cohorteLine(t, featureState({ code: 'checkpoint' }, { checkpoint: { kind: 'cp1', reason: null, openedAt: '' } })).tone).toBe('attention');
    expect(cohorteLine({ ...t, status: 'backlog' }, undefined)).toEqual({ text: 'cohorte · backlog', tone: 'neutral' });
  });

  it('drives the ticket while active (FR-10)', () => {
    expect(drivesTicket(ticket({ status: 'framing' }), undefined)).toBe(true);
    expect(drivesTicket(ticket({ status: 'done' }), undefined)).toBe(false);
    expect(drivesTicket(ticket({ status: 'building' }), featureState({}, { phase: 'abandoned' }))).toBe(false);
    expect(drivesTicket(null, undefined)).toBe(false);
  });

  it('is unknown — never "not driven" — until the root\'s tickets and the bridge switch are read (FR-10)', () => {
    // Detected root, bridge on, tickets not read yet: the write surface waits.
    expect(cohorteReading(true, bridge, 'ORB-412', '/orbit', false)).toBe(true);
    expect(cohorteReading(true, bridge, 'ORB-412', '/orbit', undefined)).toBe(true);
    // The bridge switch not read yet: the core defaults it on, so wait for it too.
    expect(cohorteReading(true, null, 'ORB-412', '/orbit', true)).toBe(true);
    // Read: the link decides.
    expect(cohorteReading(true, bridge, 'ORB-412', '/orbit', true)).toBe(false);
    // Bridge off, no cohorte root, or no ticket: jira-tickets unchanged.
    expect(cohorteReading(true, { ...bridge, enabled: false }, 'ORB-412', '/orbit', false)).toBe(false);
    expect(cohorteReading(true, bridge, 'ORB-412', null, false)).toBe(false);
    expect(cohorteReading(true, bridge, null, '/orbit', false)).toBe(false);
    // Jira off: the bridge settings are never read (hydrateJira skips them) — never "reading".
    expect(cohorteReading(false, null, 'ORB-412', '/orbit', false)).toBe(false);
    expect(cohorteReading(false, bridge, 'ORB-412', '/orbit', false)).toBe(false);
  });
});

describe('cohorteRowLine (Figma 67)', () => {
  const t = ticket({ id: 'orb-405-cap', title: 'ORB-405 Cap the backoff', status: 'pr', requester: 'Léa M.' });
  const roots = { '/orbit': { tickets: [t], features: {}, health: null, metrics: null, pollError: null, runs: [], provider: null, loaded: true } };
  it("replaces the session status with the linked ticket's cohorte line", () => {
    const on = (key: string) => ({ site: 'acme.atlassian.net', key });
    const link = (_root: string, t: { site?: string }) => t.site === 'acme.atlassian.net';
    expect(cohorteRowLine(on('ORB-405'), '/orbit', roots, link)).toEqual({ text: 'cohorte · pr', kind: 'idle', sessionId: '' });
    expect(cohorteRowLine(on('ORB-406'), '/orbit', roots, link)).toBeNull();
    expect(cohorteRowLine(on('ORB-405'), null, roots, link)).toBeNull();
    // The same key on another site is another ticket; with the bridge off there is no link at all.
    expect(cohorteRowLine({ site: 'client-b.atlassian.net', key: 'ORB-405' }, '/orbit', roots, link)).toBeNull();
    expect(cohorteRowLine(on('ORB-405'), '/orbit', roots, null)).toBeNull();
  });
});

describe('pullInstead (cohorte-run)', () => {
  it('a project Cohorte keeps in Jira is filed into from 1.1.0 only', () => {
    for (const old of ['1.0.1', '1.0.9', null, 'unknown']) expect(pullInstead('jira', old, 'ORB-412')).toMatch(/ORB-412.*@plica\/cohorte@latest/);
    for (const ok of ['1.1.0', '1.12.3']) expect(pullInstead('jira', ok, 'ORB-412')).toBeNull();
    expect(pullInstead('markdown', '1.0.1', 'ORB-412')).toBeNull();
    expect(pullInstead(null, null, 'ORB-412')).toBeNull();
  });
});

describe('filingBlocker', () => {
  const of = (over: Partial<CohorteDraftData['action']>): CohorteDraftData => ({
    action: { verb: 'ticket-create', title: 'ORB-412 x', need: 'Jira ORB-412', type: 'feature', ...over },
    expectedId: 'orb-412-x',
    folded: [],
  });
  it('says what cohorte would refuse before anything is sent, and lets a complete or tech ticket through', () => {
    expect(filingBlocker(of({}))).toMatch(/at least one acceptance criterion on a feature\. Add it in Jira/);
    expect(filingBlocker(of({ criteria: ['a'] }))).toBeNull();
    expect(filingBlocker(of({ type: 'tech' }))).toBeNull();
  });
});

describe('previewRows (FR-8)', () => {
  const draft: CohorteDraftData = {
    action: { verb: 'ticket-create', title: 'ORB-412 OAuth state retry', need: 'Jira ORB-412', type: 'bug', criteria: ['a', 'b', 'c'], requester: 'Léa M.', priority: 'high' },
    expectedId: 'orb-412-oauth-state-retry',
    folded: [],
  };
  it('maps each cohorte field to its Jira source, value and out of scope left empty', () => {
    const rows = previewRows(draft, { type: 'Bug', priority: 'High' }, true);
    expect(rows.map((r) => r.field)).toEqual(['type', 'need', 'criteria', 'requester', 'priority', 'value · out of scope', 'status']);
    expect(rows[0].value).toBe('bug ← Jira Bug');
    expect(rows[2].value).toBe('← the 3 acceptance criteria');
    expect(rows[3].value).toBe('Léa M. ← reporter');
    expect(rows[5]).toEqual({ field: 'value · out of scope', value: 'left empty — the lead asks you at CP1', muted: true });
    expect(rows[6].value).toMatch(/^backlog/);
    expect(previewRows(draft, { type: 'Bug' }, false).slice(-1)[0].value).toMatch(/^validate/);
  });
});

// ---------------------------------------------------------------- FR-9 filing

const meta = { id: 'host-1', name: 'oauth-state-retry' } as SessionMeta;
const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
const err = (code: string, message: string): Result<never> => ({ ok: false, error: { code, message } as never });
const act = (id: string, title = 'ORB-412 OAuth state retry'): Result<CohorteActData> =>
  ok({ exitCode: 0, feature: null, ticket: ticket({ id, title, status: 'validate' }) });

function deps(over: Partial<FilingDeps> = {}): FilingDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    create: async () => (calls.push('create'), act('orb-412-oauth-state-retry')),
    confirmBacklog: async (id) => (calls.push(`confirm:${id}`), { ok: true }),
    take: async (id) => (calls.push(`take:${id}`), ok({ exitCode: 0, feature: null, ticket: null })),
    host: async (id) => (calls.push(`host:${id}`), ok(meta)),
    ...over,
  };
}

describe('fileThroughCohorte (FR-9)', () => {
  it('runs create → the typed-yes strip → take → host, the id from the create document', async () => {
    const d = deps();
    const r = await fileThroughCohorte('ORB-412', true, d);
    expect(r).toEqual({ ok: true, session: meta, cohorteId: 'orb-412-oauth-state-retry' });
    expect(d.calls).toEqual(['create', 'confirm:orb-412-oauth-state-retry', 'take:orb-412-oauth-state-retry', 'host:orb-412-oauth-state-retry']);
  });

  it("accepts cohorte's -2 suffix", async () => {
    const d = deps({ create: async () => act('orb-412-oauth-state-retry-2') });
    expect((await fileThroughCohorte('ORB-412', true, d)).ok).toBe(true);
  });

  it('stops with JIRA_COHORTE_ID_MISMATCH when the created id does not carry the key', async () => {
    const d = deps({ create: async () => act('oauth-state-retry', 'OAuth state retry') });
    const r = await fileThroughCohorte('ORB-412', true, d);
    expect(r).toMatchObject({ ok: false, step: 'create', code: 'JIRA_COHORTE_ID_MISMATCH', cohorteId: 'oauth-state-retry' });
    expect(d.calls).toEqual([]);
  });

  it('stops when cohorte returns no ticket document', async () => {
    const d = deps({ create: async () => ok({ exitCode: 0, feature: null, ticket: null }) });
    expect(await fileThroughCohorte('ORB-412', true, d)).toMatchObject({ ok: false, step: 'create' });
  });

  it('nothing is taken without the typed yes: a cancelled or declined strip stops before take', async () => {
    const d = deps({ confirmBacklog: async () => ({ ok: false }) });
    const r = await fileThroughCohorte('ORB-412', true, d);
    expect(r).toEqual({ ok: false, step: 'confirm', cohorteId: 'orb-412-oauth-state-retry', message: 'Filed in cohorte as orb-412-oauth-state-retry, waiting for CP0 there.' });
    expect(d.calls.some((c) => c.startsWith('take') || c.startsWith('host'))).toBe(false);
  });

  it('a take refused (driven elsewhere) stops before the host', async () => {
    const d = deps({ take: async () => err('COHORTE_DRIVEN_ELSEWHERE', 'Another process is driving this feature (pid 7).') });
    const r = await fileThroughCohorte('ORB-412', true, d);
    expect(r).toMatchObject({ ok: false, step: 'take', code: 'COHORTE_DRIVEN_ELSEWHERE' });
    expect(d.calls.some((c) => c.startsWith('host'))).toBe(false);
  });

  it('a create failure stops at once', async () => {
    const d = deps({ create: async () => err('COHORTE_CLI_FAILED', 'boom') });
    expect(await fileThroughCohorte('ORB-412', true, d)).toMatchObject({ ok: false, step: 'create', message: 'boom' });
  });

  it('with To Do not counting as validated, skips the strip and take and only opens the host', async () => {
    const d = deps();
    expect((await fileThroughCohorte('ORB-412', false, d)).ok).toBe(true);
    expect(d.calls).toEqual(['create', 'host:orb-412-oauth-state-retry']);
  });
});
