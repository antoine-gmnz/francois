import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { nativeBoundaryFindings } from './native-boundary.mjs';

const root = fileURLToPath(new URL('../../src-tauri/src/', import.meta.url));
function rustFiles(dir, prefix) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return rustFiles(`${dir}/${entry.name}`, path);
    return entry.name.endsWith('.rs') ? [{ path, source: readFileSync(`${dir}/${entry.name}`, 'utf8') }] : [];
  });
}
test('every production Rust file satisfies the native boundary, tool-executor and seam policy', () => {
  const files = rustFiles(root.slice(0, -1), 'src-tauri/src');
  assert.ok(files.some(f => f.path === 'src-tauri/src/session/adapter/claude_code.rs'));
  assert.deepEqual(nativeBoundaryFindings(files), []);
});
test('migrated Codex execution publishes through a session port', () => {
  for (const file of ['session/adapter/codex/runner.rs', 'session/adapter/codex/translate.rs']) {
    const source = readFileSync(root + file, 'utf8');
    assert.doesNotMatch(source, /use tauri|app\.state|append_transcript\(|emit\(/);
  }
});
test('session application imports values and explicit ports only', () => {
  for (const file of readdirSync(root + 'session/application').filter(f => f.endsWith('.rs') && !f.includes('test'))) {
    const source = readFileSync(root + 'session/application/' + file, 'utf8').replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(source, /use tauri|std::process|\bEngine\b|adapter::|legacy_bridge|runtime_bridge/);
  }
});
test('no adapter writes the session; the projection is the only writer (MP-1)', () => {
  const at = (path, source) => nativeBoundaryFindings([{ path, source }]);
  const grok = 'src-tauri/src/session/adapter/grok/mod.rs';
  const openai = 'src-tauri/src/session/adapter/openai/runner.rs';
  for (const path of [grok, openai]) {
    assert.equal(at(path, 'fn f(app: &AppHandle) { emit(app, ev); }').length, 1, path);
    assert.equal(at(path, 'fn f(app: &AppHandle) { app.state::<Engine>().with_session_mut(id, |s| s.x()); }').length, 1, path);
    // Reads, the sink, comments and string literals are fine.
    assert.deepEqual(at(path, 'fn f(app: &AppHandle) { let _ = e.with_session(id, |s| 1); out.send(ev); } // emit(app) is gone\n'), []);
    assert.deepEqual(at(path, 'const N: &str = "call emit( for it";'), []);
    // Inline test modules and test files are exempt.
    assert.deepEqual(at(path, '#[cfg(test)]\nmod tests { fn t() { emit(app, ev); } }'), []);
  }
  assert.deepEqual(at('src-tauri/src/session/adapter/openai/product_tests.rs', 'fn t() { emit(a, b); }'), []);
  // Every runtime under adapter/ is in scope; the outer bridge legitimately emits.
  assert.equal(at('src-tauri/src/session/adapter/codex/native/x.rs', 'fn f() { emit(app, ev); }').length > 0, true);
  assert.deepEqual(at('src-tauri/src/session/turn.rs', 'fn f() { emit(app, ev); with_session_mut(); }'), []);
});
test('AgentRuntime is matched on only in descriptor() and adapter_for() (MP-2/MP-3)', () => {
  const at = (path, source) => nativeBoundaryFindings([{ path, source }]).filter(f => f.rule === 'runtime-dispatch');
  const any = 'src-tauri/src/session/models.rs';
  // A match arm, a multi-line or-pattern, a guarded arm and a matches! all count.
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> u8 { match r { AgentRuntime::Codex => 1, _ => 0 } }').length, 1);
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> u8 { match r {\n  AgentRuntime::Codex\n  | AgentRuntime::Grok => 1,\n  _ => 0 } }').length, 1);
  assert.equal(at(any, 'fn f(r: AgentRuntime, b: bool) -> u8 { match r { AgentRuntime::Codex if b => 1, _ => 0 } }').length, 1);
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> bool { matches!(r, AgentRuntime::ClaudeCode | AgentRuntime::Codex) }').length, 1);
  assert.equal(at(any, 'fn f(r: Option<AgentRuntime>) -> u8 { match r { None => 0, Some(AgentRuntime::Pi) => 1, Some(_) => 2 } }').length, 1);
  assert.equal(at(any, 'fn f(r: AgentRuntime, b: bool) -> u8 { match (r, b) { (AgentRuntime::Codex, true) => 1, _ => 0 } }').length, 1);
  assert.equal(at(any, 'fn f(r: Option<AgentRuntime>) -> u8 { if let Some(AgentRuntime::Pi) = r { 1 } else { 0 } }').length, 1);
  // Constructing a runtime (an arm's body, a binding) is not matching on one.
  assert.deepEqual(at(any, 'fn f(k: Option<&str>) -> (AgentRuntime, u8) { match k { Some(_) => (AgentRuntime::Francois, 1), _ => (AgentRuntime::ClaudeCode, 0) } }'), []);
  assert.deepEqual(at(any, 'fn f() { let r = AgentRuntime::Codex; let ok = r == AgentRuntime::Codex; }'), []);
  // == comparisons (MP-3), comments, strings and test modules do not.
  assert.deepEqual(at(any, 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::Codex } // AgentRuntime::Codex => x'), []);
  assert.deepEqual(at(any, 'const S: &str = "AgentRuntime::Codex => 1";'), []);
  assert.deepEqual(at(any, '#[cfg(test)]\nmod tests { fn t(r: AgentRuntime) { match r { AgentRuntime::Pi => {}, _ => {} } } }'), []);
  // The named exceptions, and only in their own function.
  const arm = 'match r { AgentRuntime::Codex => 1, _ => 0 }';
  assert.deepEqual(at('src-tauri/src/session/adapter/descriptor.rs', `fn descriptor(r: AgentRuntime) -> u8 { ${arm} }`), []);
  assert.deepEqual(at('src-tauri/src/session/adapter/mod.rs', `fn adapter_for(r: AgentRuntime) -> u8 { ${arm} }`), []);
  // MP-3: runtime_port moved behind the trait — no longer an exception.
  assert.equal(at('src-tauri/src/session/runtime_bridge.rs', `fn runtime_port(r: AgentRuntime) -> u8 { ${arm} }`).length, 1);
  assert.equal(at('src-tauri/src/session/adapter/mod.rs', `fn resolve_capability(r: AgentRuntime) -> u8 { ${arm} }`).length, 1);
});
test('a vendor runtime is named only under session/adapter/, persistence and tests (MP-3)', () => {
  const at = (path, source) => nativeBoundaryFindings([{ path, source }]).filter(f => f.rule === 'runtime-name');
  const any = 'src-tauri/src/session/mcp.rs';
  // ==, !=, a binding, a call argument — every spelling of the three vendor runtimes.
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::Codex }').length, 1);
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> bool { r != AgentRuntime :: Grok }').length, 1);
  assert.equal(at(any, 'fn f() { let r = crate::session::AgentRuntime::Francois; }').length, 1);
  assert.equal(at('src-tauri/src/project/commands.rs', 'fn f() { g(AgentRuntime::Codex); }').length, 1);
  // MP-6: any vendor variant, not a fixed list — a provider added later is covered.
  assert.equal(at(any, 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::SomeNewVendor }').length, 1);
  assert.equal(at(any, 'use crate::session::AgentRuntime::{ClaudeCode, SomeNewVendor};').length, 1);
  assert.deepEqual(at(any, 'fn f() { let _ = AgentRuntime::from_account_kind(k); }'), []);
  // Importing the variants by name would let a bare `Codex` through.
  assert.equal(at(any, 'use crate::session::AgentRuntime::{ClaudeCode, Codex};').length, 1);
  assert.equal(at(any, 'use crate::session::AgentRuntime::*;').length, 1);
  assert.deepEqual(at(any, 'use crate::session::AgentRuntime::{ClaudeCode, Pi};'), []);
  // Claude Code and the retired Pi are out of the criterion's scope.
  assert.deepEqual(at(any, 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::ClaudeCode || r == AgentRuntime::Pi }'), []);
  // Comments, strings and test modules do not count.
  assert.deepEqual(at(any, 'fn f() {} // AgentRuntime::Codex'), []);
  assert.deepEqual(at(any, 'const S: &str = "AgentRuntime::Codex";'), []);
  assert.deepEqual(at(any, '#[cfg(test)]\nmod tests { fn t() { let _ = AgentRuntime::Codex; } }'), []);
  assert.deepEqual(at('src-tauri/src/session/commands/lifecycle_tests.rs', 'fn t() { let _ = AgentRuntime::Codex; }'), []);
  // The adapter layer owns the names; persistence reads saved records by them.
  assert.deepEqual(at('src-tauri/src/session/adapter/codex_session.rs', 'fn f() -> AgentRuntime { AgentRuntime::Codex }'), []);
  assert.deepEqual(at('src-tauri/src/session/persistence.rs', 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::Codex }'), []);
  assert.deepEqual(at('src-tauri/src/session/persistence/migrate.rs', 'fn f(r: AgentRuntime) -> bool { r == AgentRuntime::Codex }'), []);
  assert.equal(at('src-tauri/src/session/runtime_bridge.rs', 'fn f() -> AgentRuntime { AgentRuntime::Codex }').length, 1);
});
