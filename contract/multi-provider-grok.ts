// contract/multi-provider-grok.ts — xAI / Grok, the fourth agent runtime, on
// the generic ACP transport (MP-5, FRAN-7). Holds ONLY the Grok wire — the
// account verbs (`addCli`, `cliLogin` since MP-6) live in contract/multi-account.ts.
//
// AgentRuntime has 'grok' in common.ts; AccountKind has 'grok-cli' in
// multi-account.ts; the capability row and `runtimeDescriptor('grok')` (with
// `liveOnlyKeys: ['permissions']`) are in multi-provider-seam.ts.
//
// Core-internal by construction: the core speaks it in
// src-tauri/src/session/adapter/acp/ (generic ACP) and acp/xai.rs (xAI's
// extensions), and translates it into the RuntimeEvents the transcript, the
// approval cards and the question cards already render. No frontend imports
// these types; they live in contract/ because this is the file a reader checks
// the core against.
//
// ── Provenance ────────────────────────────────────────────────────────────
// Every shape below was captured LIVE from `grok agent stdio` 1.0.106
// (`@xai-official/grok`), authenticated: specs/research/acp-transport.md
// (spike FRAN-2 §4, FRAN-16 §7) and specs/research/fixtures/acp/*.ndjson.
// The previous version of this file described the headless
// `grok -p --output-format streaming-json` wire (a flat `type`-tagged NDJSON,
// verified on 1.0.5 without a credential). That transport is retired: it
// could carry neither an approval (`--always-approve` was forced) nor a
// question, and its types are gone rather than kept alongside.
//
// The process: `grok --sandbox <GrokSandbox> --no-auto-update agent --no-leader
// -m <model> [--reasoning-effort <e>] [--always-approve] stdio`, one per
// session, `GROK_HOME` = the account's home. Argv is not contract surface; the
// core's grok/mod.rs documents it.

// ── Envelope ───────────────────────────────────────────────────────────────

/** JSON-RPC 2.0, one object per line. Read BY KEY: key order varies by agent.
 *  The agent's own request ids start at 0; it also answers ids the client
 *  never sent (`"skills-reload"`), which the client drops. */
export type AcpId = number | string;

export type AcpMessage =
  | { jsonrpc: '2.0'; id: AcpId; method: string; params?: unknown }
  | { jsonrpc: '2.0'; method: string; params?: unknown }
  | { jsonrpc: '2.0'; id: AcpId; result: unknown }
  | { jsonrpc: '2.0'; id: AcpId; error: { code: number; message: string; data?: unknown } };

// ── Client → agent ─────────────────────────────────────────────────────────

/** `initialize` params. Francois advertises NO fs and NO terminal: Grok then
 *  reads, writes and runs commands itself, inside its sandbox (fixture
 *  grok-client-io-off.ndjson) — Francois never executes a tool call. */
export interface AcpInitializeParams {
  protocolVersion: 1;
  clientCapabilities: { fs: { readTextFile: false; writeTextFile: false }; terminal: false };
  clientInfo: { name: 'francois'; version: string };
}

/** `authenticate`, sent before `session/new` when `initialize.authMethods`
 *  offers it. Without it `session/new` fails `-32000 Authentication required`. */
export interface AcpAuthenticateParams {
  methodId: 'grok.com';
}

/** `session/new` → `{ sessionId }` (a UUID v7 the AGENT mints — it becomes the
 *  session's resume anchor). `session/resume` takes the same params plus
 *  `sessionId` and replays nothing; `session/load` replays the history as
 *  `session/update`s marked `_meta.isReplay`. */
export interface AcpSessionParams {
  cwd: string;
  mcpServers: [];
  sessionId?: string;
}

/** `session/set_mode` — only `plan` is used (Grok announces no modes but
 *  accepts it). */
export interface AcpSetModeParams {
  sessionId: string;
  modeId: 'plan';
}

/** `session/prompt`; its RESPONSE ends the turn. No deadline: it lasts the turn. */
export interface AcpPromptParams {
  sessionId: string;
  prompt: Array<{ type: 'text'; text: string }>;
}

/** `session/cancel` — a NOTIFICATION. The pending prompt then answers
 *  `stopReason: 'cancelled'`. */
export interface AcpCancelParams {
  sessionId: string;
}

// ── Agent → client: notifications ─────────────────────────────────────────

/** `session/update` params. Anything else (`_x.ai/session_notification`,
 *  `_x.ai/sessions/changed`, `_x.ai/session/setup`, …) is ignored. */
export interface AcpSessionUpdateParams {
  sessionId: string;
  update: AcpSessionUpdate;
}

export type AcpSessionUpdate =
  /** One token per chunk. Thoughts render as a thinking block. */
  | { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk'; content: { type: 'text'; text: string } }
  /** Opens a card. Grok states the ACP `kind` only on the first update, and
   *  its own tool in `_meta['x.ai/tool']`. */
  | {
      sessionUpdate: 'tool_call';
      toolCallId: string;
      title?: string;
      kind?: AcpToolKind;
      status?: AcpToolStatus;
      rawInput?: unknown;
      _meta?: { 'x.ai/tool'?: GrokToolMeta };
    }
  | {
      sessionUpdate: 'tool_call_update';
      toolCallId: string;
      title?: string;
      kind?: AcpToolKind;
      status?: AcpToolStatus;
      rawInput?: unknown;
      content?: AcpToolContent[];
      locations?: Array<{ path: string }>;
      _meta?: { 'x.ai/tool'?: GrokToolMeta };
    }
  /** Recognized, nothing rendered. */
  | { sessionUpdate: 'user_message_chunk' | 'plan' | 'available_commands_update' | 'current_mode_update' | 'config_option_update' }
  /** ACP's own occupancy report; Grok sends none, other agents may. */
  | { sessionUpdate: 'usage_update'; used: number; size?: number }
  /** Forward compatibility: logged once, ignored. */
  | { sessionUpdate: string };

/** `ask_user` marks the question tool, whose card is hidden (the question card
 *  renders it). */
export interface GrokToolMeta {
  name?: string;
  kind?: 'read' | 'edit' | 'execute' | 'ask_user' | string;
  label?: string;
  read_only?: boolean;
}

/** Selects the card the view draws: read → Read, edit/delete/move → Edit (and
 *  a diff refresh), search → Grep, execute → Bash, fetch → WebFetch; anything
 *  else falls back to Grok's own tool name. */
export type AcpToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other' | string;

export type AcpToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export type AcpToolContent =
  | { type: 'content'; content: { type: 'text'; text: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string };

// ── Agent → client: requests ───────────────────────────────────────────────

/** `session/request_permission` — in default mode only for edits (read-only
 *  tools and plain commands are auto-approved by Grok itself). Parked as an
 *  approval card offering `allowOnce` / `denyOnce`. */
export interface AcpPermissionRequest {
  sessionId: string;
  toolCall: { toolCallId: string; kind?: AcpToolKind; title?: string; rawInput?: unknown };
  options: Array<{ optionId: string; name: string; kind: AcpPermissionOptionKind }>;
}

export type AcpPermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

/** The reply. The option is chosen BY KIND (allowOnce → `allow_once`, denyOnce
 *  → `reject_once`), never by its id; `allow_always` is never sent. A reject
 *  ends Grok's turn `stopReason: 'cancelled'` without a `session/cancel`; a
 *  stop or a closed session answers every open request `cancelled`. */
export type AcpPermissionResponse =
  | { outcome: { outcome: 'selected'; optionId: string } }
  | { outcome: { outcome: 'cancelled' } };

/** `_x.ai/ask_user_question` — xAI's extension, outside ACP (FRAN-16). Parked
 *  as a question card; `multiSelect: null` means single choice. */
export interface GrokAskUserQuestionRequest {
  sessionId: string;
  toolCallId: string;
  mode: 'default' | 'plan' | string;
  questions: Array<{
    question: string;
    options: Array<{ label: string; description: string }>;
    multiSelect: boolean | null;
  }>;
}

/** The reply, established by two live prompts (acp-transport.md §7). Answers
 *  are keyed by the question's exact text; a value is a label, free text, or —
 *  for a multi-select whose every piece is a label — a list of labels.
 *  Francois sends `accepted` (an answered card) and `cancelled` (stop, close,
 *  turn end); `chat_about_this` and `skip_interview` have no card. */
export type GrokAskUserQuestionResponse =
  | { outcome: 'accepted'; answers: Record<string, string | string[]> }
  | { outcome: 'chat_about_this'; partial_answers?: Record<string, string | string[]> }
  | { outcome: 'skip_interview' }
  | { outcome: 'cancelled' };

/** `fs/*`, `terminal/*` and any other agent request: `-32601 Method not found`. */
export const ACP_METHOD_NOT_FOUND = -32601;

// ── The turn's end ─────────────────────────────────────────────────────────

/** The `session/prompt` result. `refusal` fails the turn; every other reason —
 *  `cancelled` included, whether a stop or a denied permission — ends it
 *  cleanly. */
export interface AcpPromptResult {
  stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | string;
  _meta?: GrokPromptMeta;
}

/** Grok's usage — no ACP `usage_update`. Top level = the LAST model call (the
 *  context it occupied: `totalTokens` feeds the meter); `usage` = the turn's
 *  totals over its calls (`inputTokens` / `outputTokens`). A cancelled turn
 *  carries `totalTokens` only. Cost (`costUsdTicks`) is not read: its unit is
 *  undocumented. */
export interface GrokPromptMeta {
  totalTokens?: number;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  reasoningTokens?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cachedReadTokens?: number;
    cacheCreationTokens?: number;
    reasoningTokens?: number;
    modelCalls?: number;
    costUsdTicks?: number;
  };
}

/**
 * `permissionMode` → Grok's sandbox profile (`docs/user-guide/18-sandbox.md`),
 * which confines the agent process and every command it runs:
 * default / acceptEdits / auto → `workspace` (edits are approved on cards;
 * acceptEdits/auto answer edit requests themselves), bypassPermissions → `off`
 * (+ `--always-approve`), plan → `read-only` (+ `session/set_mode plan`), any
 * unknown mode → `read-only`. `devbox` and `strict` are never selected.
 */
export type GrokSandbox = 'off' | 'workspace' | 'devbox' | 'read-only' | 'strict';
