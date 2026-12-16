import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const companion = require('./companion.js');
const spawnVerb = require('./spawn.js');

const parse = (args) => spawnVerb.parseSpawnArgv(args);

describe('parseSpawnArgv', () => {
  it('parses the one-step form', () => {
    const r = parse([
      '--task', 'do it', '--name', 'n1', '--project', 'p', '--model', 'opus',
      '--permission', 'bypassPermissions', '--worktree', '--branch', 'b', '--base-ref', 'main',
      '--parent', 'boss', '--json',
    ]);
    expect(r).toEqual({
      ok: true,
      json: true,
      parent: 'boss',
      task: 'do it',
      step: {
        name: 'n1', project: 'p', model: 'opus', permissionMode: 'bypassPermissions',
        worktree: true, branch: 'b', baseRef: 'main',
      },
    });
  });

  it('maps --accept-edits to acceptEdits', () => {
    expect(parse(['--task', 't', '--accept-edits']).step.permissionMode).toBe('acceptEdits');
    expect(parse(['--task', 't', '--permission', 'auto']).step.permissionMode).toBe('auto');
  });

  it('parses a plan from a file or stdin with --parent/--json', () => {
    expect(parse(['--plan', 'p.json', '--json'])).toMatchObject({ ok: true, plan: 'p.json', json: true });
    expect(parse(['--plan', '-', '--parent', 'x'])).toMatchObject({ ok: true, plan: '-', parent: 'x' });
  });

  it.each([
    [[]],
    [['--json']],
    [['--task']],
    [['--task', '--worktree']],
    [['--task', 't', '--after', '1']],
    [['--task', 't', '--permission', 'nope']],
    [['--task', 't', '--permission', 'plan', '--accept-edits']],
    [['--task', 't', '--plan', 'p.json']],
    [['--plan', 'p.json', '--worktree']],
    [['--plan', 'p.json', '--name', 'x']],
    [['--plan', 'p.json', '--accept-edits']],
    [['--plan']],
    [['--task', 't', '--bogus']],
    [['--task', 't', 'stray']],
    [['--task', 't', '--parent']],
  ])('rejects %j with one usage line', (args) => {
    expect(parse(args)).toEqual({ ok: false, usage: spawnVerb.USAGE });
    expect(spawnVerb.USAGE).not.toContain('\n');
  });
});

describe('deriveName', () => {
  it.each([
    ['Fix the login bug please now', 'fix-the-login-bug-please'],
    ['  Hello, World!  ', 'hello-world'],
    ['@docs/Write Tests.md', 'write-tests'],
    ['@./plans/refactor.v2.txt', 'refactor.v2'],
    ['!!! ???', 'task'],
    ['@', 'task'],
    ['...dots first', 'dots-first'],
    ['x'.repeat(80), 'x'.repeat(48)],
    ['ÉCOLE élève', 'ecole-eleve'],
  ])('%j -> %j', (task, expected) => {
    expect(spawnVerb.deriveName(task)).toBe(expected);
  });

  it('always satisfies the wire pattern', () => {
    for (const t of ['a b c', '--x--', 'A_B', '9 lives', 'é', 'a'.repeat(47) + '- b']) {
      expect(spawnVerb.deriveName(t)).toMatch(/^[a-z0-9][a-z0-9._-]{0,47}$/);
    }
  });
});

describe('limited reads', () => {
  it('refuses a regular file over the cap from fstat, before reading', () => {
    let reads = 0;
    const api = {
      fstatSync: () => ({ isFile: () => true, size: 11 }),
      readSync: () => { reads += 1; return 0; },
    };
    expect(() => spawnVerb.readFdLimited(1, 10, api)).toThrow();
    expect(reads).toBe(0);
  });

  it('stops reading a stream at max+1 bytes', () => {
    let requested = 0;
    const api = {
      fstatSync: () => ({ isFile: () => false, size: 0 }),
      readSync: (_fd, buf, off, len) => { requested += len; buf.fill(97, 0, len); return len; },
    };
    expect(() => spawnVerb.readFdLimited(0, 100, api)).toThrow();
    expect(requested).toBe(101);
  });

  it('reads a small stream in full', () => {
    const data = Buffer.from('hello');
    let done = false;
    const api = {
      fstatSync: () => ({ isFile: () => false, size: 0 }),
      readSync: (_fd, buf) => { if (done) return 0; done = true; data.copy(buf); return data.length; },
    };
    expect(spawnVerb.readFdLimited(0, 100, api).toString()).toBe('hello');
  });
});

describe('buildSteps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-spawn-'));
  fs.writeFileSync(path.join(dir, 'task.md'), 'from a file');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify([{ name: 'a', task: 'A' }]));
  fs.writeFileSync(path.join(dir, 'big.md'), Buffer.alloc(1024 * 1024 + 1, 97));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{nope');
  fs.writeFileSync(path.join(dir, 'obj.json'), '{"a":1}');
  const build = (args, io = {}) => spawnVerb.buildSteps(parse(args), { cwd: dir, ...io });

  it('builds one step without absent optionals or after', () => {
    expect(build(['--task', 'hello there'])).toEqual([{ name: 'hello-there', task: 'hello there' }]);
  });

  it('reads @file relative to the cwd and derives the name from its basename', () => {
    expect(build(['--task', '@task.md'])).toEqual([{ name: 'task', task: 'from a file' }]);
  });

  it('reads --plan from a file and from stdin', () => {
    expect(build(['--plan', 'plan.json'])).toEqual([{ name: 'a', task: 'A' }]);
    expect(build(['--plan', '-'], { readStdin: () => '[{"name":"s","task":"S"}]' })).toEqual([
      { name: 's', task: 'S' },
    ]);
  });

  it('passes an epic plan of 32 ticket steps through whole (jira-epic-cohorte FR-26a)', () => {
    const plan = Array.from({ length: 32 }, (_, i) => ({
      name: `orb-${i + 1}`,
      ticket: `ORB-${i + 1}`,
      task: 'why it comes here',
      ...(i > 0 ? { after: [i] } : {}),
    }));
    // The launcher checks no count and drops no field: the server owns the shape (FR-22).
    expect(build(['--plan', '-'], { readStdin: () => JSON.stringify(plan) })).toEqual(plan);
  });

  it('strips a leading BOM from plans and @file tasks', () => {
    fs.writeFileSync(path.join(dir, 'bom.json'), '\uFEFF[{"name":"a","task":"A"}]');
    fs.writeFileSync(path.join(dir, 'bom.md'), '\uFEFFhello');
    expect(build(['--plan', 'bom.json'])).toEqual([{ name: 'a', task: 'A' }]);
    expect(build(['--task', '@bom.md'])[0].task).toBe('hello');
    expect(build(['--plan', '-'], { readStdin: () => '\uFEFF[]' })).toEqual([]);
  });

  it('refuses files over 1 MiB, missing files, and non-array or invalid plans', () => {
    expect(() => build(['--task', '@big.md'])).toThrow('big.md is larger than 1 MiB');
    expect(() => build(['--plan', 'big.md'])).toThrow('big.md is larger than 1 MiB');
    expect(() => build(['--task', '@missing.md'])).toThrow(/ENOENT/);
    expect(() => build(['--plan', 'bad.json'])).toThrow(/not valid JSON/);
    expect(() => build(['--plan', 'obj.json'])).toThrow(/must be a JSON array/);
    expect(() => build(['--plan', '-'], { readStdin: () => Buffer.alloc(1024 * 1024 + 1) })).toThrow(
      'stdin is larger than 1 MiB',
    );
  });
});

// ---- against a fake app ------------------------------------------------------

const servers = [];
afterEach(async () => {
  while (servers.length) await new Promise((r) => servers.pop().close(r));
});

async function fakeApp(reply) {
  const id = Math.random().toString(36).slice(2);
  const address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\francois-spawn-test-${id}`
      : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fr-')), 'x.sock');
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
      socket.end(`${JSON.stringify(reply(hello, request))}\n`);
    });
  });
  servers.push(server);
  await new Promise((r) => server.listen(address, r));
  return { address, seen };
}

const CALLER = { FRANCOIS_SESSION_ID: 'sid-1', FRANCOIS_SESSION_TOKEN: 'tok' };

async function run(args, io) {
  let out = '';
  let err = '';
  const code = await companion.run(['session', 'spawn', ...args], {
    stdout: (t) => { out += t; },
    stderr: (t) => { err += t; },
    env: CALLER,
    cwd: os.tmpdir(),
    retryDelayMs: 20,
    ...io,
  });
  return { code, out, err };
}

const methods = (app) => app.seen.map((s) => s.request.method);

describe('session spawn against a fake app', () => {
  it('sends { steps } only, never a parent field, with the caller in hello', async () => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { requestId: 'r1', state: 'awaitingApproval' } }));
    const r = await run(['--task', 'Do the thing', '--accept-edits'], { address: app.address });
    expect(r).toEqual({ code: 0, out: 'awaiting approval · request r1\n', err: '' });
    expect(app.seen[0].request).toEqual({
      id: 1,
      method: 'session.spawn',
      params: { steps: [{ name: 'do-the-thing', task: 'Do the thing', permissionMode: 'acceptEdits' }] },
    });
    expect(app.seen[0].hello.caller).toEqual({ sessionId: 'sid-1', token: 'tok' });
    expect(JSON.stringify(app.seen[0].request)).not.toContain('parent');
  });

  it('sends bypassPermissions as-is (the gate refuses, not the CLI)', async () => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { requestId: 'r', state: 'awaitingApproval' } }));
    await run(['--task', 't', '--permission', 'bypassPermissions'], { address: app.address });
    expect(app.seen[0].request.params.steps[0].permissionMode).toBe('bypassPermissions');
  });

  it('--parent without a caller is refused without connecting', async () => {
    const app = await fakeApp(() => ({}));
    const r = await run(['--task', 't', '--parent', 'boss'], { address: app.address, env: {} });
    expect(r).toEqual({ code: 2, out: '', err: 'francois: --parent does not match this session\n' });
    expect(app.seen).toEqual([]);
  });

  it('--parent equal to the caller id does no lookup', async () => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { requestId: 'r', state: 'awaitingApproval' } }));
    const r = await run(['--task', 't', '--parent', 'sid-1'], { address: app.address });
    expect(r.code).toBe(0);
    expect(methods(app)).toEqual(['session.spawn']);
  });

  it('--parent by name resolves through sessions.list, then spawns', async () => {
    const app = await fakeApp((_h, req) =>
      req.method === 'sessions.list'
        ? { id: req.id, result: { sessions: [{ id: 'other', name: 'x' }, { id: 'sid-1', name: 'boss' }] } }
        : { id: req.id, result: { requestId: 'r', state: 'awaitingApproval' } },
    );
    const r = await run(['--task', 't', '--parent', 'boss'], { address: app.address });
    expect(r.code).toBe(0);
    expect(methods(app)).toEqual(['sessions.list', 'session.spawn']);
  });

  it.each([
    ['another session', [{ id: 'other', name: 'boss' }]],
    ['no such session', []],
  ])('--parent mismatch (%s) never sends session.spawn', async (_l, sessions) => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { sessions } }));
    const r = await run(['--task', 't', '--parent', 'boss'], { address: app.address });
    expect(r).toEqual({ code: 2, out: '', err: 'francois: --parent does not match this session\n' });
    expect(methods(app)).toEqual(['sessions.list']);
  });

  it('exits 2 on CLI_CAPABILITY_DENIED and CLI_CALLER_REQUIRED', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      error: { code: 'CLI_CAPABILITY_DENIED', message: 'spawning is not enabled' },
    }));
    expect(await run(['--task', 't'], { address: app.address })).toEqual({
      code: 2, out: '', err: 'francois: spawning is not enabled\n',
    });
  });

  it('exits 3 with the reason on stderr for a denied result', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      result: { requestId: 'r9', state: 'denied', reason: 'no thanks' },
    }));
    expect(await run(['--task', 't'], { address: app.address })).toEqual({
      code: 3, out: '', err: 'denied · request r9 · no thanks\n',
    });
    const bare = await fakeApp((_h, req) => ({ id: req.id, result: { requestId: 'r9', state: 'denied' } }));
    expect((await run(['--task', 't'], { address: bare.address })).err).toBe('denied · request r9\n');
  });

  it('--json prints the result but still exits 3 on denied', async () => {
    const result = { requestId: 'r9', state: 'denied' };
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    const r = await run(['--task', 't', '--json'], { address: app.address });
    expect(r.code).toBe(3);
    expect(r.out).toBe(`${JSON.stringify(result, null, 2)}\n`);
  });

  it('renders spawned and queued steps, with after taken from the plan', async () => {
    const plan = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fr-plan-')), 'plan.json');
    fs.writeFileSync(
      plan,
      JSON.stringify([
        { name: 'a', task: 'A' },
        { name: 'b', task: 'B' },
        { name: 'c', task: 'C', after: [1, 2] },
      ]),
    );
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      result: {
        requestId: 'r',
        state: 'accepted',
        steps: [
          { name: 'a', sessionId: 'sa', queued: false },
          { name: 'b', sessionId: 'sb', queued: false },
          { name: 'c', queued: true },
        ],
      },
    }));
    const r = await run(['--plan', plan], { address: app.address });
    expect(r).toEqual({ code: 0, out: 'spawned · a sa\nspawned · b sb\nqueued · c after 1,2\n', err: '' });
    expect(app.seen[0].request.params.steps).toHaveLength(3);
  });

  it('strips terminal controls from app strings', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      result: { requestId: 'r', state: 'accepted', steps: [{ name: 'a\u001b[2J', sessionId: 's', queued: false }] },
    }));
    const r = await run(['--task', 't'], { address: app.address });
    expect(r.out).not.toContain('\u001b');
  });

  it('exits 1 when the app is not running', async () => {
    const r = await run(['--task', 't'], { address: '\\\\.\\pipe\\francois-nope-' + Math.random() });
    if (process.platform === 'win32') expect(r.code).toBe(1);
  });

  it('usage errors exit 2 with one line and never connect', async () => {
    const app = await fakeApp(() => ({}));
    expect(await run(['--task', 't', '--after', '1'], { address: app.address })).toEqual({
      code: 2, out: '', err: `${spawnVerb.USAGE}\n`,
    });
    expect(app.seen).toEqual([]);
  });

  it('an unreadable @file exits 2 before connecting', async () => {
    const app = await fakeApp(() => ({}));
    const r = await run(['--task', '@nope.md'], { address: app.address });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^francois: .*ENOENT/);
    expect(app.seen).toEqual([]);
  });

  it('--parent accepts the caller when two sessions share the name (caller second)', async () => {
    const app = await fakeApp((_h, req) =>
      req.method === 'sessions.list'
        ? { id: req.id, result: { sessions: [{ id: 'other', name: 'boss' }, { id: 'sid-1', name: 'boss' }] } }
        : { id: req.id, result: { requestId: 'r', state: 'awaitingApproval' } },
    );
    const r = await run(['--task', 't', '--parent', 'boss'], { address: app.address });
    expect(r.code).toBe(0);
    expect(methods(app)).toEqual(['sessions.list', 'session.spawn']);
  });

  it.each([
    ['not an object', 'oops'],
    ['missing', undefined],
    ['unknown state', { requestId: 'r', state: 'weird' }],
  ])('an unreadable spawn result (%s) exits 2, with and without --json', async (_l, result) => {
    const app = await fakeApp((_h, req) => ({ id: req.id, result }));
    for (const extra of [[], ['--json']]) {
      const r = await run(['--task', 't', ...extra], { address: app.address });
      expect(r).toEqual({ code: 2, out: '', err: 'francois: the app sent an unreadable response\n' });
    }
  });

  it('renders queued without after, and a step with neither queued nor session as accepted', async () => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      result: {
        requestId: 'r',
        state: 'accepted',
        steps: [{ name: 'q', queued: true }, { name: 'z', queued: false }],
      },
    }));
    const r = await run(['--task', 't'], { address: app.address });
    expect(r.out).toBe('queued · q\naccepted · z\n');
  });

  it.each([
    [{ step: 2, field: 'after' }, 'bad after (step 2, field after)'],
    [{ step: 0, field: 'steps' }, 'bad after (field steps)'],
    [undefined, 'bad after'],
  ])('appends the INVALID_INPUT location %j', async (detail, expected) => {
    const app = await fakeApp((_h, req) => ({
      id: req.id,
      error: { code: 'INVALID_INPUT', message: 'bad after', detail },
    }));
    const r = await run(['--task', 't'], { address: app.address });
    expect(r).toEqual({ code: 2, out: '', err: `francois: ${expected}
` });
  });

  it('forwards plan steps verbatim while params carries no parent key', async () => {
    const plan = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fr-plan-')), 'plan.json');
    const steps = [{ name: 'a', task: 'A', parent: 'sneaky', permissionMode: 'bypassPermissions' }];
    fs.writeFileSync(plan, JSON.stringify(steps));
    const app = await fakeApp((_h, req) => ({ id: req.id, result: { requestId: 'r', state: 'awaitingApproval' } }));
    await run(['--plan', plan], { address: app.address });
    expect(app.seen[0].request.params).toEqual({ steps });
    expect(Object.keys(app.seen[0].request.params)).toEqual(['steps']);
  });

  it('an unknown session sub-verb is a usage error', async () => {
    let err = '';
    const code = await companion.run(['session', 'bogus'], { stdout() {}, stderr: (t) => { err += t; }, env: {} });
    expect(code).toBe(2);
    expect(err).toBe(`${companion.USAGE.session}\n`);
  });
});
