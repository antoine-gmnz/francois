'use strict';

/**
 * CLI companion client (specs/cli-companion.md FR-25..FR-34): `francois version |
 * sessions | agents --status | session status | session wait` talk to the RUNNING
 * app over its per-user socket /
 * named pipe. Plain CommonJS, node:* only — no dependency.
 *
 * The protocol constants below are mirrored BY HAND from contract/cli-companion.ts;
 * companion.test.mjs fails when they drift.
 */

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const spawnVerb = require('./spawn.js');

const CLI_PROTOCOL_VERSION = 1;
const CLI_ENV = {
  socket: 'FRANCOIS_SOCKET',
  sessionId: 'FRANCOIS_SESSION_ID',
  token: 'FRANCOIS_SESSION_TOKEN',
};
const METHODS = {
  version: 'version',
  sessionsList: 'sessions.list',
  agentsStatus: 'agents.status',
  sessionStatus: 'session.status',
  sessionWait: 'session.wait',
  sessionSpawn: 'session.spawn',
};

/** Production Tauri identifier (FR-1). The dev build is reached via FRANCOIS_SOCKET only. */
const APP_ID = 'com.francois.desktop';

const CONNECT_TIMEOUT_MS = 250;
const RETRY_DELAY_MS = 200;
const RESPONSE_TIMEOUT_MS = 5000;
const MAX_FRAME_BYTES = 1024 * 1024;
/** FR-20: the server's session.wait default and clamp; FR-27 adds 5 s on top. */
const WAIT_DEFAULT_MS = 110_000;
const WAIT_MIN_MS = 1_000;
const WAIT_MAX_MS = 540_000;
const WAIT_MAX_SESSIONS = 16;

const NOT_RUNNING_MESSAGE = 'francois is not running — start the app first';

const USAGE = {
  version: 'usage: francois version [--json]',
  sessions: 'usage: francois sessions [--parent <id>] [--json]',
  agents: 'usage: francois agents --status [--session <id>] [--json]',
  session:
    'usage: francois session status [<id>] [--json] | francois session wait (<id>… | --request <id>) [--timeout <s>] [--json] | francois session spawn (--task <text|@file> ... | --plan <file|->) [--parent <name|id>] [--json]',
};

/** The verbs this module owns. */
const VERBS = ['version', 'sessions', 'agents', 'session'];

// ---- address (FR-1) ---------------------------------------------------------

/**
 * Where the app listens. Every input is injectable so tests never touch the real
 * production address.
 */
function resolveAddress(env = process.env, deps = {}) {
  const override = env[CLI_ENV.socket];
  if (override) return override;

  const platform = deps.platform || process.platform;
  const username = deps.username !== undefined ? deps.username : os.userInfo().username;
  if (platform === 'win32') return `\\\\.\\pipe\\${APP_ID}-${username}`;

  const home = deps.home || os.homedir();
  const sockName = `${APP_ID}.sock`;
  const xdg = env.XDG_RUNTIME_DIR;
  if (xdg && xdgUsable(xdg, deps)) return path.join(xdg, sockName);
  return path.join(home, '.francois', sockName);
}

function xdgUsable(dir, deps) {
  const statSync = deps.statSync || fs.statSync;
  const accessSync = deps.accessSync || fs.accessSync;
  const getuid = deps.getuid || (typeof process.getuid === 'function' ? process.getuid.bind(process) : null);
  try {
    const st = statSync(dir);
    if (!st.isDirectory()) return false;
    if (getuid && st.uid !== getuid()) return false;
    accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// ---- argv (FR-30..32) -------------------------------------------------------

/**
 * @returns {{ok: true, verb: string, json: boolean, parent?: string, session?: string}
 *   | {ok: false, usage: string}}
 */
function parseArgv(argv) {
  const verb = argv[0];
  if (!VERBS.includes(verb)) return { ok: false, usage: USAGE.version };
  if (verb === 'session') return parseSession(argv.slice(1));
  const usage = USAGE[verb];
  const out = { ok: true, verb, json: false };
  let status = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      out.json = true;
    } else if (verb === 'sessions' && arg === '--parent') {
      const value = argv[(i += 1)];
      if (!value || value.startsWith('--')) return { ok: false, usage };
      out.parent = value;
    } else if (verb === 'agents' && arg === '--status') {
      status = true;
    } else if (verb === 'agents' && arg === '--session') {
      const value = argv[(i += 1)];
      if (!value || value.startsWith('--')) return { ok: false, usage };
      out.session = value;
    } else {
      return { ok: false, usage };
    }
  }
  if (verb === 'agents' && !status) return { ok: false, usage };
  return out;
}

/**
 * FR-33/FR-34: `session status [<id>]` and `session wait (<id>… | --request <id>)
 * [--timeout <s>]`. `--timeout` is seconds.
 */
function parseSession(args) {
  const usage = USAGE.session;
  const sub = args[0];
  if (sub !== 'status' && sub !== 'wait') return { ok: false, usage };
  const out = { ok: true, verb: 'session', sub, json: false, ids: [] };
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      out.json = true;
    } else if (sub === 'wait' && arg === '--request') {
      const value = args[(i += 1)];
      if (!value || value.startsWith('--') || out.request) return { ok: false, usage };
      out.request = value;
    } else if (sub === 'wait' && arg === '--timeout') {
      const value = args[(i += 1)];
      const seconds = Number(value);
      if (!value || !Number.isFinite(seconds) || seconds <= 0) return { ok: false, usage };
      out.timeoutMs = Math.round(seconds * 1000);
    } else if (arg.startsWith('--')) {
      return { ok: false, usage };
    } else {
      out.ids.push(arg);
    }
  }
  if (sub === 'status' && out.ids.length > 1) return { ok: false, usage };
  if (sub === 'wait') {
    const forms = (out.ids.length > 0 ? 1 : 0) + (out.request ? 1 : 0);
    if (forms !== 1 || out.ids.length > WAIT_MAX_SESSIONS) return { ok: false, usage };
  }
  return out;
}

/** FR-27: a wait's response timeout is its (clamped) wait plus 5 s. */
function responseTimeoutFor(parsed) {
  if (parsed.verb !== 'session' || parsed.sub !== 'wait') return RESPONSE_TIMEOUT_MS;
  const wait = Math.min(WAIT_MAX_MS, Math.max(WAIT_MIN_MS, parsed.timeoutMs ?? WAIT_DEFAULT_MS));
  return wait + RESPONSE_TIMEOUT_MS;
}

/** The request for a parsed verb. `agents` falls back to the cwd only when no --session. */
function buildRequest(parsed, cwd) {
  if (parsed.verb === 'version') return { method: METHODS.version };
  if (parsed.verb === 'session' && parsed.sub === 'status') {
    return parsed.ids.length > 0
      ? { method: METHODS.sessionStatus, params: { sessionId: parsed.ids[0] } }
      : { method: METHODS.sessionStatus };
  }
  if (parsed.verb === 'session') {
    const params = parsed.request ? { requestId: parsed.request } : { sessionIds: parsed.ids };
    if (parsed.timeoutMs !== undefined) params.timeoutMs = parsed.timeoutMs;
    return { method: METHODS.sessionWait, params };
  }
  if (parsed.verb === 'sessions') {
    return parsed.parent
      ? { method: METHODS.sessionsList, params: { parentId: parsed.parent } }
      : { method: METHODS.sessionsList };
  }
  return {
    method: METHODS.agentsStatus,
    params: parsed.session ? { sessionId: parsed.session } : { cwd },
  };
}

/** FR-28: identity only from the two env vars, only when BOTH are set. */
function buildHello(env = process.env) {
  const sessionId = env[CLI_ENV.sessionId];
  const token = env[CLI_ENV.token];
  const hello = { protocol: CLI_PROTOCOL_VERSION };
  if (sessionId && token) hello.caller = { sessionId, token };
  return hello;
}

// ---- rendering (§8) ---------------------------------------------------------

// Session names, cwds and tasks come from the app/model: keep terminal controls out of tables.
// eslint-disable-next-line no-control-regex -- the control range IS the subject
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

function clean(value) {
  return String(value === undefined || value === null ? '' : value).replace(CONTROL_RE, ' ');
}

/** No header; every column but the last padded to max(len)+3; the last as-is. */
function renderTable(rows) {
  if (rows.length === 0) return '';
  const cells = rows.map((row) => row.map(clean));
  const cols = cells[0].length;
  const widths = [];
  for (let c = 0; c < cols - 1; c += 1) {
    widths.push(Math.max(...cells.map((row) => row[c].length)) + 3);
  }
  return (
    cells
      .map((row) => row.map((cell, c) => (c < cols - 1 ? cell.padEnd(widths[c]) : cell)).join(''))
      .join('\n') + '\n'
  );
}

/** `m:ss`, or `h:mm:ss` from an hour up. */
function formatElapsed(startedAt, endedAt, now) {
  const end = typeof endedAt === 'number' ? endedAt : now;
  const total = Math.max(0, Math.floor((end - startedAt) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** FR-32: lastActivity while running/idle (task if none yet); task once done/error. */
function agentDetail(agent) {
  if (agent.status === 'running' || agent.status === 'idle') return agent.lastActivity || agent.task || '';
  return agent.task || '';
}

/** jira-epic-cohorte FR-31: a ticket's host reads its cohorte stage instead of its own status. */
function statusCell(s) {
  if (!s.cohorte) return s.status;
  return `cohorte · ${s.cohorte.phase || s.cohorte.step || '—'}`;
}

function sessionsTable(result) {
  const sessions = (result && result.sessions) || [];
  return renderTable(
    sessions.map((s) => [s.name, statusCell(s), (s.model && s.model.label) || '', s.cwd]),
  );
}

/**
 * jira-epic-cohorte FR-31: under `session status`, the ticket a host carries, then an epic's steps:
 * `cohorte · KEY · <id> · <phase> · step <state>` and `KEY · name · state · phase · after … · held …`.
 */
function cohorteLines(result) {
  const out = [];
  const c = result && result.cohorte;
  if (c) {
    out.push(
      `cohorte · ${clean(c.key)} · ${clean(c.cohorteId) || '—'} · ${clean(c.phase) || '—'} · step ${clean(c.step)}\n`,
    );
  }
  const steps = (result && result.epic) || [];
  if (steps.length > 0) {
    out.push(
      renderTable(
        steps.map((s) => [
          s.key,
          s.name,
          s.step,
          s.phase || '—',
          (s.after || []).length ? `after ${(s.after || []).join(',')}` : '—',
          s.hold ? `held ${s.hold}` : '—',
        ]),
      ),
    );
  }
  return out.join('');
}

function agentsTable(result, now) {
  const agents = (result && result.agents) || [];
  return renderTable(
    agents.map((a) => [a.name, a.status, formatElapsed(a.startedAt, a.endedAt, now), agentDetail(a)]),
  );
}

/** `183k`, `1.2M`, or the bare number under 1000. */
function formatTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?';
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** FR-33: `name · status · model.label · context used/limit · waiting on you|—`. */
function sessionStatusRow(status) {
  const s = (status && status.session) || {};
  return [
    s.name,
    s.status,
    (s.model && s.model.label) || '',
    `${formatTokens(s.contextUsedTokens)}/${formatTokens(s.contextLimitTokens)}`,
    status && status.waitingOnUser ? 'waiting on you' : '—',
  ];
}

/** FR-35 vocabulary, reused by `session wait --request`. */
function requestLines(request) {
  if (!request) return '';
  const id = clean(request.requestId);
  if (request.state === 'awaitingApproval') return `awaiting approval · request ${id}\n`;
  if (request.state === 'denied') {
    return `denied · request ${id}${request.reason ? ` · ${clean(request.reason)}` : ''}\n`;
  }
  return (request.steps || [])
    .map((step) =>
      step.queued || !step.sessionId
        ? `queued · ${clean(step.name)}\n`
        : `spawned · ${clean(step.name)} ${clean(step.sessionId)}\n`,
    )
    .join('');
}

function waitOutput(result) {
  if (result.request) return requestLines(result.request);
  const table = renderTable((result.sessions || []).map(sessionStatusRow));
  const removed = (result.removed || []).map((id) => `removed · ${clean(id)}\n`).join('');
  return table + removed;
}

function render(parsed, result, now) {
  if (parsed.json) return `${JSON.stringify(result, null, 2)}\n`;
  if (parsed.verb === 'version') return `francois ${clean(result.app)} (protocol ${clean(result.protocol)})\n`;
  if (parsed.verb === 'sessions') return sessionsTable(result);
  if (parsed.verb === 'session' && parsed.sub === 'status') {
    return renderTable([sessionStatusRow(result)]) + cohorteLines(result);
  }
  if (parsed.verb === 'session') return waitOutput(result || {});
  return agentsTable(result, now);
}

// ---- transport (FR-26, FR-27, FR-6) -----------------------------------------

/** One connect attempt with our own timer. Resolves {socket} or {code}. */
function connectOnce(address, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect(address);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      resolve(value);
    };
    const onConnect = () => finish({ socket });
    const onError = (error) => {
      socket.destroy();
      finish({ code: error.code || 'EUNKNOWN', message: error.message });
    };
    const timer = setTimeout(() => {
      socket.destroy();
      finish({ code: 'ETIMEDOUT', message: 'connect timed out' });
    }, timeoutMs);
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connect per FR-26. Resolves {socket}, {notRunning: true} or {error: message}.
 */
async function connect(address, opts = {}) {
  const connectTimeout = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const retryDelay = opts.retryDelayMs ?? RETRY_DELAY_MS;
  const first = await connectOnce(address, connectTimeout);
  if (first.socket) return first;
  if (first.code === 'ENOENT') return { notRunning: true };
  if (first.code === 'EACCES') return { error: first.message };
  if (!['ECONNREFUSED', 'EBUSY', 'ETIMEDOUT'].includes(first.code)) return { error: first.message };

  await sleep(retryDelay);
  const second = await connectOnce(address, connectTimeout);
  if (second.socket) return second;
  if (second.code === 'EACCES') return { error: second.message };
  return { notRunning: true };
}

/**
 * One request over one connection. Resolves {response} (the parsed line) or
 * {error: message}. Never rejects.
 */
function exchange(socket, hello, request, timeoutMs) {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(
      () => finish({ error: 'the app did not respond in time' }),
      timeoutMs,
    );
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const nl = buffer.indexOf(0x0a);
      if (nl >= 0) {
        try {
          finish({ response: JSON.parse(buffer.subarray(0, nl).toString('utf8')) });
        } catch {
          finish({ error: 'the app sent an unreadable response' });
        }
      } else if (buffer.length > MAX_FRAME_BYTES) {
        finish({ error: 'the app sent an oversized response' });
      }
    });
    socket.on('error', (error) => finish({ error: error.message }));
    socket.on('close', () => finish({ error: 'the app closed the connection without answering' }));
    socket.write(`${JSON.stringify(hello)}\n${JSON.stringify(request)}\n`);
  });
}

// ---- entry ------------------------------------------------------------------

/**
 * Run one verb. Everything environmental is injectable; resolves to the exit code
 * and never calls process.exit.
 *
 * @param {string[]} argv  arguments after `francois` (argv[0] is the verb)
 * @param {object} [io]
 */
async function run(argv, io = {}) {
  const stdout = io.stdout || ((text) => process.stdout.write(text));
  const stderr = io.stderr || ((text) => process.stderr.write(text));
  const env = io.env || process.env;
  const cwd = io.cwd || process.cwd();
  const now = io.now || (() => Date.now());
  const address = io.address || resolveAddress(env, io.addressDeps);

  // FR-35: `session spawn` has its own parser and output (lib/spawn.js);
  // `session status|wait` go through parseArgv like the other verbs.
  if (argv[0] === 'session' && argv[1] === 'spawn') {
    return spawnVerb.runSpawn(argv.slice(2), { ...io, stdout, stderr, cwd }, {
      connect,
      exchange,
      buildHello,
      clean,
      address,
      env,
      NOT_RUNNING_MESSAGE,
      opts: io,
      timeoutMs: io.responseTimeoutMs ?? RESPONSE_TIMEOUT_MS,
    });
  }

  const parsed = parseArgv(argv);
  if (!parsed.ok) {
    stderr(`${parsed.usage}\n`);
    return 2;
  }

  const link = await connect(address, io);
  if (link.notRunning) {
    stderr(`${NOT_RUNNING_MESSAGE}\n`);
    return 1;
  }
  if (link.error) {
    stderr(`francois: ${link.error}\n`);
    return 2;
  }

  const { method, params } = buildRequest(parsed, cwd);
  const request = params === undefined ? { id: 1, method } : { id: 1, method, params };
  const outcome = await exchange(
    link.socket,
    buildHello(env),
    request,
    io.responseTimeoutMs ?? responseTimeoutFor(parsed),
  );
  if (outcome.error) {
    stderr(`francois: ${outcome.error}\n`);
    return 2;
  }

  const { response } = outcome;
  if (!response || typeof response !== 'object') {
    stderr('francois: the app sent an unreadable response\n');
    return 2;
  }
  if (response.error) {
    const err = response.error;
    stderr(`francois: ${clean(err.message || err.code || 'request failed')}\n`);
    const candidates = err.code === 'SESSION_AMBIGUOUS' && err.detail && err.detail.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      stderr(renderTable(candidates.map((c) => [c.id, c.name])));
      stderr('francois: pass --session <id> to choose one\n');
    }
    return 2;
  }

  stdout(render(parsed, response.result, now()));
  // FR-34: a timed-out wait is still a success (exit 0) — the agent waits again.
  if (parsed.verb === 'session' && response.result && response.result.timedOut) stderr('timed out\n');
  return 0;
}

module.exports = {
  CLI_PROTOCOL_VERSION,
  CLI_ENV,
  METHODS,
  APP_ID,
  NOT_RUNNING_MESSAGE,
  USAGE,
  VERBS,
  resolveAddress,
  parseArgv,
  buildRequest,
  buildHello,
  renderTable,
  formatElapsed,
  agentDetail,
  formatTokens,
  cohorteLines,
  responseTimeoutFor,
  connect,
  run,
};
