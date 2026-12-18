// Fake ACP agent: `<cli> … stdio` speaking JSON-RPC 2.0 over NDJSON, as the
// agents in specs/research/acp-transport.md do. No model, account, network or
// project files — the ACP suite runs it through the production spawn path.
// argv: <scenario> <record file> <...the argv the profile built>
// Scenarios:
//   handshake:<ndjson>  replay a captured handshake (the agent's stdout for the
//                       spike's `initialize` (id 1) then `session/new` (id 2)):
//                       each request gets the captured response to the same
//                       method, after the notifications captured before it.
//                       `authenticate` is never in a handshake capture: it is
//                       answered `{}` (synthetic — an unauthenticated agent would
//                       start its own login instead).
//   turn                a scripted turn: streamed text, an edit that asks for
//                       permission, then `end_turn` — or `cancelled` once the
//                       client sends `session/cancel` or rejects the edit.
const fs = require('node:fs');
const readline = require('node:readline');
const [scenario, record, ...argv] = process.argv.slice(1);
const log = (value) => fs.appendFileSync(record, JSON.stringify(value) + '\n');
log({ pid: process.pid, argv, env: process.env, cwd: process.cwd() });

const write = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const respond = (id, result) => write({ id, result });
const fail = (id, code, message) => write({ id, error: { code, message } });
const update = (sessionId, u) => write({ method: 'session/update', params: { sessionId, update: u } });

// ---------- handshake:<ndjson> ----------
// The spike sent `initialize` as id 1 and `session/new` as id 2 (§1).
const CAPTURED_ID = { initialize: 1, 'session/new': 2 };
function capturedHandshake(path) {
  const before = {}; // captured id → notifications sent ahead of its response
  const response = {};
  let pending = [];
  for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const msg = JSON.parse(line);
    if (msg.method !== undefined && msg.id === undefined) {
      pending.push(msg);
    } else if (msg.id !== undefined && msg.method === undefined) {
      before[msg.id] = pending;
      response[msg.id] = msg;
      pending = [];
    }
  }
  return { before, response };
}

function replay(capture, msg) {
  if (msg.method === 'authenticate') return respond(msg.id, {});
  const captured = CAPTURED_ID[msg.method];
  if (captured === undefined || !capture.response[captured]) {
    return fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
  for (const n of capture.before[captured]) write(n);
  const { result, error } = capture.response[captured];
  write(error !== undefined ? { id: msg.id, error } : { id: msg.id, result });
}

// ---------- turn ----------
const SESSION = 'fake-acp-session';
let prompt = null; // the in-flight `session/prompt` id
let ask = null; // the in-flight permission request id
const ASK_ID = 'perm-1';

function scripted(msg) {
  if (msg.method === 'initialize') {
    return respond(msg.id, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: {} },
      authMethods: [],
      agentInfo: { name: 'fake-acp', version: '0' },
    });
  }
  if (msg.method === 'session/new') return respond(msg.id, { sessionId: SESSION });
  if (msg.method === 'session/load') return respond(msg.id, null);
  if (msg.method === 'session/set_mode') return respond(msg.id, {});
  if (msg.method === 'session/prompt') {
    prompt = msg.id;
    update(SESSION, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Editing ' } });
    update(SESSION, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'notes.txt.' } });
    update(SESSION, { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Edit notes.txt', kind: 'edit', status: 'pending' });
    ask = ASK_ID;
    return write({
      id: ASK_ID,
      method: 'session/request_permission',
      params: {
        sessionId: SESSION,
        toolCall: { toolCallId: 'call-1', title: 'Edit notes.txt', kind: 'edit' },
        options: [
          { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
  }
  if (msg.method === 'session/cancel') {
    if (prompt !== null) respond(prompt, { stopReason: 'cancelled' });
    prompt = null;
    return;
  }
  if (msg.method === undefined && msg.id === ask) {
    ask = null;
    const chosen = msg.result && msg.result.outcome && msg.result.outcome.optionId;
    if (prompt === null) return;
    if (chosen !== 'allow-once') {
      update(SESSION, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'failed' });
      respond(prompt, { stopReason: 'cancelled' });
    } else {
      update(SESSION, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' });
      update(SESSION, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' Done.' } });
      respond(prompt, { stopReason: 'end_turn' });
    }
    prompt = null;
    return;
  }
  if (msg.method !== undefined && msg.id !== undefined) fail(msg.id, -32601, `Method not found: ${msg.method}`);
}

// ---------- the wire ----------
const capture = scenario.startsWith('handshake:') ? capturedHandshake(scenario.slice('handshake:'.length)) : null;
// Pipe writes are asynchronous on Windows: exit only once stdout has drained.
const exitFlushed = (code) => process.stdout.write('', () => process.exit(code));
readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (line.trim() === '') return;
    const msg = JSON.parse(line);
    log({ stdin: msg });
    if (capture) replay(capture, msg);
    else if (scenario === 'turn') scripted(msg);
    else fail(msg.id, -32603, `unknown scenario ${scenario}`);
  })
  .on('close', () => exitFlushed(0)); // stdin EOF is what ends an ACP agent
