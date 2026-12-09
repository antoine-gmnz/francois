'use strict';

/**
 * CLI companion client (specs/cli-companion.md FR-25..FR-32): `francois version |
 * sessions | agents --status` talk to the RUNNING app over its per-user socket /
 * named pipe. Plain CommonJS, node:* only — no dependency.
 *
 * The protocol constants below are mirrored BY HAND from contract/cli-companion.ts;
 * companion.test.mjs fails when they drift.
 */

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
};

/** Production Tauri identifier (FR-1). The dev build is reached via FRANCOIS_SOCKET only. */
const APP_ID = 'com.francois.desktop';

const CONNECT_TIMEOUT_MS = 250;
const RETRY_DELAY_MS = 200;
const RESPONSE_TIMEOUT_MS = 5000;
const MAX_FRAME_BYTES = 1024 * 1024;

const NOT_RUNNING_MESSAGE = 'francois is not running — start the app first';

const USAGE = {
  version: 'usage: francois version [--json]',
  sessions: 'usage: francois sessions [--parent <id>] [--json]',
  agents: 'usage: francois agents --status [--session <id>] [--json]',
};

/** The verbs this module owns today. `session` is deliberately absent (later ticket). */
const VERBS = ['version', 'sessions', 'agents'];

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

/** The request for a parsed verb. `agents` falls back to the cwd only when no --session. */
function buildRequest(parsed, cwd) {
  if (parsed.verb === 'version') return { method: METHODS.version };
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

function sessionsTable(result) {
  const sessions = (result && result.sessions) || [];
  return renderTable(
    sessions.map((s) => [s.name, s.status, (s.model && s.model.label) || '', s.cwd]),
  );
}

function agentsTable(result, now) {
  const agents = (result && result.agents) || [];
  return renderTable(
    agents.map((a) => [a.name, a.status, formatElapsed(a.startedAt, a.endedAt, now), agentDetail(a)]),
  );
}

function render(parsed, result, now) {
  if (parsed.json) return `${JSON.stringify(result, null, 2)}\n`;
  if (parsed.verb === 'version') return `francois ${clean(result.app)} (protocol ${clean(result.protocol)})\n`;
  if (parsed.verb === 'sessions') return sessionsTable(result);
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
    io.responseTimeoutMs ?? RESPONSE_TIMEOUT_MS,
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
  connect,
  run,
};
