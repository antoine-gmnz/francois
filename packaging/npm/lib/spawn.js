'use strict';

/**
 * `francois session spawn` (specs/cli-companion.md FR-23, FR-24, FR-29, FR-35).
 * Plain CommonJS, node:* only. Pure helpers + the verb's orchestration; the
 * transport (connect / exchange / hello) is PASSED IN by companion.js, so there
 * is no require cycle between the two modules.
 *
 * The client validates only what it must to build a request (argv shape, file
 * size, JSON-ness). The shape of a step (names, `after`, 32 KiB, 1..32, `ticket`) is the
 * server's to validate (FR-22), and escalation is never refused here (FR-24).
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_FILE_BYTES = 1024 * 1024;
const PERMISSIONS = ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions'];
const UNREADABLE = 'francois: the app sent an unreadable response';
const PARENT_MISMATCH = 'francois: --parent does not match this session';

const USAGE =
  'usage: francois session spawn (--task <text|@file> [--name <n>] [--project <p>] [--model <m>] ' +
  '[--permission default|plan|acceptEdits|auto|bypassPermissions | --accept-edits] [--worktree] ' +
  '[--branch <b>] [--base-ref <ref>] | --plan <file|->) [--parent <name|id>] [--json]';

/** Flags taking one value, mapped to their SpawnStep field. */
const STEP_VALUE_FLAGS = {
  '--name': 'name',
  '--project': 'project',
  '--model': 'model',
  '--branch': 'branch',
  '--base-ref': 'baseRef',
};

// ---- argv --------------------------------------------------------------------

/**
 * @param {string[]} args arguments after `session spawn`
 * @returns {{ok: true, json: boolean, parent?: string, task?: string, plan?: string,
 *   step: object} | {ok: false, usage: string}}
 */
function parseSpawnArgv(args) {
  const fail = { ok: false, usage: USAGE };
  const out = { ok: true, json: false, step: {} };
  let permission;
  let acceptEdits = false;
  let oneStepFlag = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const value = () => {
      i += 1;
      const v = args[i];
      return v === undefined || v.startsWith('--') ? undefined : v;
    };
    if (arg === '--json') {
      out.json = true;
    } else if (arg === '--parent') {
      const v = value();
      if (v === undefined) return fail;
      out.parent = v;
    } else if (arg === '--plan') {
      const v = value();
      if (v === undefined) return fail;
      out.plan = v;
    } else if (arg === '--task') {
      const v = value();
      if (v === undefined) return fail;
      out.task = v;
      oneStepFlag = true;
    } else if (arg === '--permission') {
      const v = value();
      if (v === undefined || !PERMISSIONS.includes(v)) return fail;
      permission = v;
      oneStepFlag = true;
    } else if (arg === '--accept-edits') {
      acceptEdits = true;
      oneStepFlag = true;
    } else if (arg === '--worktree') {
      out.step.worktree = true;
      oneStepFlag = true;
    } else if (Object.prototype.hasOwnProperty.call(STEP_VALUE_FLAGS, arg)) {
      const v = value();
      if (v === undefined) return fail;
      out.step[STEP_VALUE_FLAGS[arg]] = v;
      oneStepFlag = true;
    } else {
      return fail; // unknown flag (incl. --after), or a stray positional
    }
  }

  if (permission !== undefined && acceptEdits) return fail;
  if (acceptEdits) permission = 'acceptEdits';
  if (permission !== undefined) out.step.permissionMode = permission;

  if (out.plan !== undefined) {
    if (oneStepFlag) return fail;
  } else if (out.task === undefined) {
    return fail;
  }
  return out;
}

// ---- name derivation ---------------------------------------------------------

/**
 * Client-side convenience, NOT a spec rule: FR-35 makes `--name` optional but
 * `SpawnStep.name` is required on the wire, so an omitted name is derived from the
 * task. `@file` → the file's basename without extension; otherwise the first ~5
 * words. Sanitised to the wire pattern `^[a-z0-9][a-z0-9._-]{0,47}$`; `task` if
 * nothing usable is left. Uniqueness is not our problem (single-step form).
 */
function deriveName(task) {
  let base;
  if (task.startsWith('@')) {
    base = path.basename(task.slice(1).replace(/\\/g, '/'));
    base = base.replace(/\.[^.]*$/, '');
  } else {
    base = task.trim().split(/\s+/).slice(0, 5).join(' ');
  }
  const name = base
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // keep the letter, drop its accent: élève → eleve
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return name || 'task';
}

// ---- input -------------------------------------------------------------------

class InputError extends Error {}
class TooLarge extends Error {}

/**
 * Read an open fd without trusting it to be small: a regular file is fstat'ed and
 * refused BEFORE any read; anything else (stdin, a FIFO) is read in chunks and
 * stopped at max+1 bytes. `api` is injectable for tests.
 */
function readFdLimited(fd, max = MAX_FILE_BYTES, api = fs) {
  const st = api.fstatSync(fd);
  if (st.isFile() && st.size > max) throw new TooLarge();
  const chunks = [];
  let total = 0;
  const chunk = Buffer.alloc(64 * 1024);
  while (total <= max) {
    let n;
    try {
      n = api.readSync(fd, chunk, 0, Math.min(chunk.length, max + 1 - total), null);
    } catch (error) {
      if (error && error.code === 'EOF') break; // Windows: end of a closed pipe
      if (error && error.code === 'EAGAIN') continue;
      throw error;
    }
    if (n === 0) break;
    chunks.push(Buffer.from(chunk.subarray(0, n)));
    total += n;
  }
  if (total > max) throw new TooLarge();
  return Buffer.concat(chunks);
}

function readPathLimited(file, api = fs) {
  const fd = api.openSync(file, 'r');
  try {
    return readFdLimited(fd, MAX_FILE_BYTES, api);
  } finally {
    api.closeSync(fd);
  }
}

function readLimited(read, label) {
  let buf;
  try {
    buf = read();
  } catch (error) {
    if (error instanceof TooLarge) throw new InputError(`${label} is larger than 1 MiB`);
    throw new InputError(error && error.message ? error.message : String(error));
  }
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  if (bytes.length > MAX_FILE_BYTES) throw new InputError(`${label} is larger than 1 MiB`);
  return bytes.toString('utf8').replace(/^\uFEFF/, ''); // editors on Windows add a BOM
}

/**
 * Turn parsed argv into the wire steps. Throws InputError (exit 2) on unreadable
 * or oversized input, or a plan that is not a JSON array.
 */
function buildSteps(parsed, io) {
  const cwd = io.cwd || process.cwd();
  const readFile = io.readFile || ((p) => readPathLimited(path.resolve(cwd, p)));
  const readStdin = io.readStdin || (() => readFdLimited(0));

  if (parsed.plan !== undefined) {
    const label = parsed.plan === '-' ? 'stdin' : parsed.plan;
    const text = readLimited(parsed.plan === '-' ? readStdin : () => readFile(parsed.plan), label);
    let steps;
    try {
      steps = JSON.parse(text);
    } catch (error) {
      throw new InputError(`${label} is not valid JSON: ${error.message}`);
    }
    if (!Array.isArray(steps)) throw new InputError(`${label} must be a JSON array of steps`);
    return steps;
  }

  let task = parsed.task;
  const fromFile = task.startsWith('@');
  if (fromFile) {
    const file = task.slice(1);
    task = readLimited(() => readFile(file), file);
  }
  const { name: givenName, ...rest } = parsed.step;
  const name = givenName !== undefined ? givenName : deriveName(parsed.task);
  return [{ name, task, ...rest }];
}

// ---- rendering (FR-35) -------------------------------------------------------

/** @returns {{stdout: string, stderr: string, code: number}} */
function renderOutcome(result, sentSteps, json, clean) {
  const known = ['awaitingApproval', 'accepted', 'denied'];
  if (!result || typeof result !== 'object' || !known.includes(result.state)) {
    return { stdout: '', stderr: `${UNREADABLE}\n`, code: 2 };
  }
  const code = result && result.state === 'denied' ? 3 : 0;
  let stderr = '';
  let stdout = '';
  if (result && result.state === 'denied') {
    stderr = `denied · request ${clean(result.requestId)}${
      result.reason ? ` · ${clean(result.reason)}` : ''
    }\n`;
  }
  if (json) return { stdout: `${JSON.stringify(result, null, 2)}\n`, stderr: '', code };
  if (result && result.state === 'awaitingApproval') {
    stdout = `awaiting approval · request ${clean(result.requestId)}\n`;
  } else if (result && result.state === 'accepted') {
    for (const step of result.steps || []) {
      if (step.queued) {
        const sent = sentSteps.find((s) => s && s.name === step.name);
        const after = sent && Array.isArray(sent.after) ? sent.after.join(',') : '';
        stdout += `queued · ${clean(step.name)}${after ? ` after ${clean(after)}` : ''}\n`;
      } else if (step.sessionId) {
        stdout += `spawned · ${clean(step.name)} ${clean(step.sessionId)}\n`;
      } else {
        stdout += `accepted · ${clean(step.name)}\n`;
      }
    }
  }
  return { stdout, stderr, code };
}

// ---- orchestration -----------------------------------------------------------

/**
 * Run `francois session spawn`. `t` is companion.js's transport:
 * `{connect, exchange, buildHello, clean, address, env, NOT_RUNNING_MESSAGE, opts, timeoutMs}`.
 * Resolves to the exit code; never throws.
 */
async function runSpawn(args, io, t) {
  const stdout = io.stdout;
  const stderr = io.stderr;
  const usage = () => {
    stderr(`${USAGE}\n`);
    return 2;
  };

  const parsed = parseSpawnArgv(args);
  if (!parsed.ok) return usage();

  // FR-23: --parent is an assertion about the caller, never a field on the wire.
  // The caller comes from env exactly like buildHello.
  const hello = t.buildHello(t.env);
  const caller = hello.caller;
  if (parsed.parent !== undefined && !caller) {
    stderr(`${PARENT_MISMATCH}\n`);
    return 2;
  }

  let steps;
  try {
    steps = buildSteps(parsed, io);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    stderr(`francois: ${error.message}\n`);
    return 2;
  }

  // One request per connection (the server answers one request, then closes).
  const call = async (request) => {
    const link = await t.connect(t.address, t.opts);
    if (link.notRunning) return { code: 1, message: t.NOT_RUNNING_MESSAGE };
    if (link.error) return { code: 2, message: `francois: ${link.error}` };
    const outcome = await t.exchange(link.socket, hello, request, t.timeoutMs);
    if (outcome.error) return { code: 2, message: `francois: ${outcome.error}` };
    const { response } = outcome;
    if (!response || typeof response !== 'object') {
      return { code: 2, message: UNREADABLE };
    }
    if (response.error) {
      const err = response.error;
      const d = err.code === 'INVALID_INPUT' && err.detail && typeof err.detail === 'object' ? err.detail : {};
      const where = [];
      if (Number.isInteger(d.step) && d.step > 0) where.push(`step ${d.step}`);
      if (typeof d.field === 'string' && d.field) where.push(`field ${d.field}`);
      const suffix = where.length ? ` (${t.clean(where.join(', '))})` : '';
      return {
        code: 2,
        message: `francois: ${t.clean(err.message || err.code || 'request failed')}${suffix}`,
      };
    }
    return { result: response.result };
  };
  const fail = (r) => {
    stderr(`${r.message}\n`);
    return r.code;
  };

  // A name cannot be checked locally, so a --parent that is not our own session id
  // costs one READ-ONLY sessions.list lookup. The spec says "before connecting"; the
  // spawn request itself is still never sent on a mismatch.
  if (parsed.parent !== undefined && parsed.parent !== caller.sessionId) {
    const listed = await call({ id: 1, method: 'sessions.list' });
    if (listed.message) return fail(listed);
    const sessions = (listed.result && listed.result.sessions) || [];
    // Names are not unique: accept when the caller itself carries that name.
    if (!sessions.some((s) => s && s.id === caller.sessionId && s.name === parsed.parent)) {
      stderr(`${PARENT_MISMATCH}\n`);
      return 2;
    }
  }

  const spawned = await call({ id: 1, method: 'session.spawn', params: { steps } });
  if (spawned.message) return fail(spawned);

  const out = renderOutcome(spawned.result, steps, parsed.json, t.clean);
  if (out.stdout) stdout(out.stdout);
  if (out.stderr) stderr(out.stderr);
  return out.code;
}

module.exports = {
  MAX_FILE_BYTES,
  USAGE,
  PARENT_MISMATCH,
  parseSpawnArgv,
  deriveName,
  buildSteps,
  readFdLimited,
  readPathLimited,
  renderOutcome,
  runSpawn,
};
