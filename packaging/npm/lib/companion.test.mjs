import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const companion = require('./companion.js');
const here = path.dirname(fileURLToPath(import.meta.url));

// ---- drift (spec §5.3) -------------------------------------------------------

describe('contract mirror', () => {
  const contract = fs.readFileSync(path.join(here, '../../../contract/cli-companion.ts'), 'utf8');

  it('mirrors CLI_PROTOCOL_VERSION', () => {
    const m = /export const CLI_PROTOCOL_VERSION = (\d+);/.exec(contract);
    expect(Number(m[1])).toBe(companion.CLI_PROTOCOL_VERSION);
  });

  it('mirrors CLI_ENV', () => {
    const block = /export const CLI_ENV = \{([\s\S]*?)\} as const;/.exec(contract)[1];
    const parsed = Object.fromEntries(
      [...block.matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]),
    );
    expect(companion.CLI_ENV).toEqual(parsed);
  });

  it('mirrors the method strings it uses', () => {
    const union = /export type CliMethod =([\s\S]*?);/.exec(contract)[1];
    const known = [...union.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    for (const method of Object.values(companion.METHODS)) expect(known).toContain(method);
    expect(companion.METHODS.sessionSpawn).toBe('session.spawn');
    expect(known).toContain('session.spawn');
  });
});

// ---- pure helpers ------------------------------------------------------------

describe('resolveAddress', () => {
  it('prefers FRANCOIS_SOCKET', () => {
    expect(companion.resolveAddress({ FRANCOIS_SOCKET: '/x/y.sock' })).toBe('/x/y.sock');
  });

  it('uses the production pipe on Windows, username verbatim', () => {
    expect(companion.resolveAddress({}, { platform: 'win32', username: 'Jo Bloggs' })).toBe(
      '\\\\.\\pipe\\com.francois.desktop-Jo Bloggs',
    );
  });

  const ok = {
    platform: 'linux',
    home: '/home/u',
    getuid: () => 1000,
    statSync: () => ({ isDirectory: () => true, uid: 1000 }),
    accessSync: () => {},
  };

  it('uses XDG_RUNTIME_DIR when owned and writable', () => {
    expect(companion.resolveAddress({ XDG_RUNTIME_DIR: '/run/user/1000' }, ok)).toBe(
      path.join('/run/user/1000', 'com.francois.desktop.sock'),
    );
  });

  it.each([
    ['missing', { statSync: () => { throw new Error('ENOENT'); } }],
    ['owned by someone else', { statSync: () => ({ isDirectory: () => true, uid: 0 }) }],
    ['not writable', { accessSync: () => { throw new Error('EACCES'); } }],
  ])('falls back to ~/.francois when the XDG dir is %s', (_label, override) => {
    expect(companion.resolveAddress({ XDG_RUNTIME_DIR: '/run/user/1000' }, { ...ok, ...override })).toBe(
      path.join('/home/u', '.francois', 'com.francois.desktop.sock'),
    );
  });

  it('falls back to ~/.francois without XDG_RUNTIME_DIR', () => {
    expect(companion.resolveAddress({}, ok)).toBe(
      path.join('/home/u', '.francois', 'com.francois.desktop.sock'),
    );
  });
});

describe('parseArgv', () => {
  it('parses version / sessions / agents', () => {
    expect(companion.parseArgv(['version', '--json'])).toEqual({ ok: true, verb: 'version', json: true });
    expect(companion.parseArgv(['sessions', '--parent', 'p1'])).toMatchObject({ verb: 'sessions', parent: 'p1' });
    expect(companion.parseArgv(['agents', '--status', '--session', 's1', '--json'])).toMatchObject({
      verb: 'agents',
      session: 's1',
      json: true,
    });
  });

  it.each([
    [['agents']],
    [['agents', '--session', 's1']],
    [['agents', '--status', '--session']],
    [['sessions', '--parent']],
    [['sessions', '--parent', '--json']],
    [['version', '--nope']],
    [['sessions', 'extra']],
    [['session']],
    [['session', 'spawn']],
    [['session', 'status', 'a', 'b']],
    [['session', 'status', '--request', 'r']],
    [['session', 'wait']],
    [['session', 'wait', 's1', '--request', 'r']],
    [['session', 'wait', '--request']],
    [['session', 'wait', 's1', '--timeout']],
    [['session', 'wait', 's1', '--timeout', 'soon']],
    [['session', 'wait', 's1', '--timeout', '0']],
    [['session', 'wait', ...Array.from({ length: 17 }, (_, i) => `s${i}`)]],
  ])('rejects %j with a usage line', (argv) => {
    const r = companion.parseArgv(argv);
    expect(r.ok).toBe(false);
    expect(r.usage).toMatch(/^usage: francois /);
  });
});

describe('request / hello', () => {
  it('builds the requests', () => {
    const p = (a) => companion.parseArgv(a);
    expect(companion.buildRequest(p(['version']), '/c')).toEqual({ method: 'version' });
    expect(companion.buildRequest(p(['sessions']), '/c')).toEqual({ method: 'sessions.list' });
    expect(companion.buildRequest(p(['sessions', '--parent', 'x']), '/c')).toEqual({
      method: 'sessions.list',
      params: { parentId: 'x' },
    });
    expect(companion.buildRequest(p(['agents', '--status']), '/c')).toEqual({
      method: 'agents.status',
      params: { cwd: '/c' },
    });
    expect(companion.buildRequest(p(['agents', '--status', '--session', 's']), '/c')).toEqual({
      method: 'agents.status',
      params: { sessionId: 's' },
    });
    expect(companion.buildRequest(p(['session', 'status']), '/c')).toEqual({ method: 'session.status' });
    expect(companion.buildRequest(p(['session', 'status', 's']), '/c')).toEqual({
      method: 'session.status',
      params: { sessionId: 's' },
    });
    expect(companion.buildRequest(p(['session', 'wait', 'a', 'b', '--timeout', '2.5']), '/c')).toEqual({
      method: 'session.wait',
      params: { sessionIds: ['a', 'b'], timeoutMs: 2500 },
    });
    expect(companion.buildRequest(p(['session', 'wait', '--request', 'r']), '/c')).toEqual({
      method: 'session.wait',
      params: { requestId: 'r' },
    });
  });

  it('waits timeoutMs + 5 s for a wait answer (FR-27), 5 s otherwise', () => {
    const p = (a) => companion.parseArgv(a);
    expect(companion.responseTimeoutFor(p(['version']))).toBe(5000);
    expect(companion.responseTimeoutFor(p(['session', 'status']))).toBe(5000);
    expect(companion.responseTimeoutFor(p(['session', 'wait', 's']))).toBe(115_000);
    expect(companion.responseTimeoutFor(p(['session', 'wait', 's', '--timeout', '30']))).toBe(35_000);
    expect(companion.responseTimeoutFor(p(['session', 'wait', 's', '--timeout', '0.1']))).toBe(6_000);
    expect(companion.responseTimeoutFor(p(['session', 'wait', 's', '--timeout', '9999']))).toBe(545_000);
  });

  it('sends caller only when both env vars are set', () => {
    expect(companion.buildHello({})).toEqual({ protocol: 1 });
    expect(companion.buildHello({ FRANCOIS_SESSION_ID: 's' })).toEqual({ protocol: 1 });
    expect(companion.buildHello({ FRANCOIS_SESSION_TOKEN: 't' })).toEqual({ protocol: 1 });
    expect(companion.buildHello({ FRANCOIS_SESSION_ID: 's', FRANCOIS_SESSION_TOKEN: 't' })).toEqual({
      protocol: 1,
      caller: { sessionId: 's', token: 't' },
    });
  });
});

describe('rendering', () => {
  it('pads every column but the last to max+3', () => {
    expect(companion.renderTable([['a', 'running', 'x'], ['bbb', 'idle', 'yy']])).toBe(
      'a     running   x\nbbb   idle      yy\n',
    );
  });

  it('renders nothing for zero rows', () => {
    expect(companion.renderTable([])).toBe('');
  });

  it('formats elapsed as m:ss and h:mm:ss', () => {
    expect(companion.formatElapsed(0, 252_000)).toBe('4:12');
    expect(companion.formatElapsed(0, undefined, 41_000)).toBe('0:41');
    expect(companion.formatElapsed(0, 3_723_000)).toBe('1:02:03');
    expect(companion.formatElapsed(5_000, 1_000)).toBe('0:00');
  });

  it('picks the detail column', () => {
    const base = { task: 'T', lastActivity: 'L' };
    expect(companion.agentDetail({ ...base, status: 'running' })).toBe('L');
    expect(companion.agentDetail({ ...base, status: 'idle' })).toBe('L');
    expect(companion.agentDetail({ ...base, status: 'done' })).toBe('T');
    expect(companion.agentDetail({ ...base, status: 'error' })).toBe('T');
    expect(companion.agentDetail({ task: 'T', status: 'running' })).toBe('T');
  });
});

// ---- fake server -------------------------------------------------------------

const servers = [];
afterEach(async () => {
  while (servers.length) await new Promise((r) => servers.pop().close(r));
});

function tempAddress() {
  const id = Math.random().toString(36).slice(2);
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\francois-test-${id}`
    : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fr-')), 'x.sock');
}

/** Fake app: collects the two lines, answers with `reply(hello, request)` (null = stay silent). */
async function fakeApp(reply) {
  const address = tempAddress();
  const seen = [];
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('error', () => {});
    socket.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split('\n');
      if (lines.length < 3) return;
      const [hello, request] = lines.map((l) => (l ? JSON.parse(l) : null));
      seen.push({ hello, request });
      const out = reply(hello, request);
      if (out !== null) socket.end(`${JSON.stringify(out)}\n`);
    });
  });
  servers.push(server);
  await new Promise((r) => server.listen(address, r));
  return { address, seen };
}

async function runVerb(argv, io) {
  let out = '';
  let err = '';
  const code = await companion.run(argv, {
    stdout: (t) => { out += t; },
    stderr: (t) => { err += t; },
    env: {},
    cwd: '/work/here',
    now: () => 100_000,
    retryDelayMs: 20,
    ...io,
  });
  return { code, out, err };
}

describe('run against a fake app', () => {
  it('prints the version', async () => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { app: '0.84.0', protocol: 1 } }));
    const r = await runVerb(['version'], { address: app.address });
    expect(r).toEqual({ code: 0, out: 'francois 0.84.0 (protocol 1)\n', err: '' });
    expect(app.seen[0]).toEqual({ hello: { protocol: 1 }, request: { id: 1, method: 'version' } });
  });

  it('prints --json as indented JSON only', async () => {
    const result = { sessions: [] };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await runVerb(['sessions', '--json'], { address: app.address });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${JSON.stringify(result, null, 2)}\n`);
  });

  it('prints the sessions table and exits 0 on zero rows', async () => {
    const sessions = [
      { name: 'acme-api', status: 'running', model: { label: 'Sonnet 5' }, cwd: '/p/acme-api' },
      { name: 'billing-svc', status: 'idle', model: { label: 'Opus 5' }, cwd: '/w/billing' },
    ];
    let result = { sessions };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await runVerb(['sessions'], { address: app.address });
    expect(r.out).toBe(
      'acme-api      running   Sonnet 5   /p/acme-api\nbilling-svc   idle      Opus 5     /w/billing\n',
    );
    result = { sessions: [] };
    expect(await runVerb(['sessions'], { address: app.address })).toEqual({ code: 0, out: '', err: '' });
  });

  it('shows a ticket host as cohorte · <phase> in the sessions table (jira-epic-cohorte FR-31)', async () => {
    const sessions = [
      { name: 'orb-412', status: 'idle', model: { label: 'Opus 5' }, cwd: '/w/orbit',
        cohorte: { key: 'ORB-412', cohorteId: 'orb-412-x', phase: 'cp2', step: 'active' } },
      { name: 'plain', status: 'running', model: { label: 'Sonnet 5' }, cwd: '/w/p' },
    ];
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { sessions } }));
    const r = await runVerb(['sessions'], { address: app.address });
    expect(r.out).toBe(
      'orb-412   cohorte · cp2   Opus 5     /w/orbit\nplain     running         Sonnet 5   /w/p\n',
    );
  });

  it('adds the cohorte stage and the epic steps under session status (FR-31)', () => {
    expect(companion.cohorteLines({})).toBe('');
    expect(
      companion.cohorteLines({
        cohorte: { key: 'ORB-412', cohorteId: 'orb-412-x', phase: null, step: 'queued' },
      }),
    ).toBe('cohorte · ORB-412 · orb-412-x · — · step queued\n');
    const epic = [
      { key: 'ORB-412', name: 'oauth', step: 'active', phase: 'pr', after: [] },
      { key: 'ORB-415', name: 'cap', step: 'queued', phase: null, after: ['ORB-412'], hold: 'cp0' },
    ];
    expect(companion.cohorteLines({ epic })).toBe(
      'ORB-412   oauth   active   pr   —               —\n' +
        'ORB-415   cap     queued   —    after ORB-412   held cp0\n',
    );
  });

  it('prints the agents table, sending cwd and the caller identity', async () => {
    const agents = [
      { name: 'test-writer', status: 'running', startedAt: 0, lastActivity: 'Editing a.ts', task: 'T1' },
      { name: 'dep-auditor', status: 'done', startedAt: 0, endedAt: 41_000, lastActivity: 'x', task: 'Audit' },
    ];
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { sessionId: 's', agents } }));
    const r = await runVerb(['agents', '--status'], {
      address: app.address,
      env: { FRANCOIS_SESSION_ID: 'sid', FRANCOIS_SESSION_TOKEN: 'tok' },
    });
    expect(r.out).toBe('test-writer   running   1:40   Editing a.ts\ndep-auditor   done      0:41   Audit\n');
    expect(app.seen[0].request.params).toEqual({ cwd: '/work/here' });
    expect(app.seen[0].hello.caller).toEqual({ sessionId: 'sid', token: 'tok' });
    expect(r.out + r.err).not.toContain('tok');
  });

  it('exits 1 immediately with the verbatim message when nothing listens (ENOENT)', async () => {
    const started = Date.now();
    const r = await runVerb(['version'], { address: tempAddress() });
    expect(r).toEqual({ code: 1, out: '', err: 'francois is not running — start the app first\n' });
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('exits 2 with `francois: <message>` for an error response', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      error: { code: 'CLI_CALLER_INVALID', message: 'bad token' },
    }));
    const r = await runVerb(['version'], { address: app.address });
    expect(r).toEqual({ code: 2, out: '', err: 'francois: bad token\n' });
  });

  it('lists candidates and suggests --session for SESSION_AMBIGUOUS', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      error: {
        code: 'SESSION_AMBIGUOUS',
        message: 'two sessions share this directory',
        detail: { candidates: [{ id: 'id-1', name: 'alpha' }, { id: 'id-22', name: 'beta' }] },
      },
    }));
    const r = await runVerb(['agents', '--status'], { address: app.address });
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('francois: two sessions share this directory\n');
    expect(r.err).toContain('id-1    alpha\nid-22   beta\n');
    expect(r.err).toContain('--session <id>');
  });

  it('exits 2 when the app does not answer in time', async () => {
    const app = await fakeApp(() => null);
    const r = await runVerb(['version'], { address: app.address, responseTimeoutMs: 80 });
    expect(r).toEqual({ code: 2, out: '', err: 'francois: the app did not respond in time\n' });
  });

  const statusOf = (name, status, waitingOnUser) => ({
    session: {
      name,
      status,
      model: { label: 'Sonnet 5' },
      contextUsedTokens: 42_300,
      contextLimitTokens: 200_000,
    },
    waitingOnUser,
    agentsRunning: 0,
  });

  it('prints one session status line', async () => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: statusOf('api', 'awaiting_approval', true) }));
    const r = await runVerb(['session', 'status', 's1'], { address: app.address });
    expect(r).toEqual({
      code: 0,
      out: 'api   awaiting_approval   Sonnet 5   42k/200k   waiting on you\n',
      err: '',
    });
    expect(app.seen[0].request).toEqual({ id: 1, method: 'session.status', params: { sessionId: 's1' } });
  });

  it('prints a line per waited session and the removed ones', async () => {
    const result = { timedOut: false, sessions: [statusOf('api', 'idle', false)], removed: ['gone'] };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await runVerb(['session', 'wait', 's1', 'gone'], { address: app.address });
    expect(r).toEqual({ code: 0, out: 'api   idle   Sonnet 5   42k/200k   —\nremoved · gone\n', err: '' });
  });

  it('exits 0 with `timed out` on stderr when the wait timed out', async () => {
    const result = { timedOut: true, sessions: [statusOf('api', 'running', false)] };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await runVerb(['session', 'wait', 's1', '--timeout', '1', '--json'], { address: app.address });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${JSON.stringify(result, null, 2)}\n`);
    expect(r.err).toBe('timed out\n');
    expect(app.seen[0].request.params).toEqual({ sessionIds: ['s1'], timeoutMs: 1000 });
  });

  it('prints a spawn request state for --request', async () => {
    const result = { timedOut: false, request: { requestId: 'r1', state: 'awaitingApproval' } };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await runVerb(['session', 'wait', '--request', 'r1'], { address: app.address });
    expect(r).toEqual({ code: 0, out: 'awaiting approval · request r1\n', err: '' });
  });

  it('exits 2 with one usage line and never connects on a usage error', async () => {
    const r = await runVerb(['agents'], { address: tempAddress() });
    expect(r).toEqual({ code: 2, out: '', err: `${companion.USAGE.agents}\n` });
  });
});
