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
  const grok = 'src-tauri/src/session/adapter/grok/runner.rs';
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
