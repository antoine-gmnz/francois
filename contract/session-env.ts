// contract/session-env.ts — session-env (specs/session-env.md §5).
// Per-session environment variables: an optional `env` map on
// `francois:session:create` (SessionCreateInput.env in session-engine.ts),
// snapshotted at creation, persisted with the session and added to every turn
// child it spawns. Only allow-listed keys are accepted; the core
// (src-tauri/src/session/child_env.rs) holds the same constants, in the same order.

/** The only key prefixes a session may set. Widening this list is a spec change. */
export const SESSION_ENV_KEY_PREFIXES: readonly string[] = ['HAMEAU_'];
/** At most this many entries per session. */
export const MAX_SESSION_ENV_VARS = 32;
/** Keys: `[A-Z_][A-Z0-9_]*`, at most this many characters, and longer than their prefix. */
export const MAX_SESSION_ENV_KEY_LENGTH = 128;
/** Values: at most this many UTF-8 bytes, no NUL. An empty string is allowed. */
export const MAX_SESSION_ENV_VALUE_LENGTH = 4096;

/** key → value. Every key must pass the rules above or the whole create is refused. */
export type SessionEnvVars = Record<string, string>;

/** Why `SESSION_ENV_DENIED` refused the create. */
export type SessionEnvDenialReason =
  | 'prefix' // the key is not under SESSION_ENV_KEY_PREFIXES (or is the bare prefix)
  | 'name' // the key is not [A-Z_][A-Z0-9_]* or is over MAX_SESSION_ENV_KEY_LENGTH
  | 'valueTooLong' // over MAX_SESSION_ENV_VALUE_LENGTH bytes
  | 'valueNul' // the value contains U+0000
  | 'tooMany'; // more than MAX_SESSION_ENV_VARS entries (no `key`)

/** `AppError.detail` of a `SESSION_ENV_DENIED` error. */
export interface SessionEnvDeniedDetail {
  key?: string; // the first refused key, in key order; absent for 'tooMany'
  reason: SessionEnvDenialReason;
}
