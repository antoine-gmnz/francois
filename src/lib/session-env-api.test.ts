import { expect, it, vi } from 'vitest';
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
import { sessionCreate } from './api';
import { SESSION_ENV_KEY_PREFIXES } from '../../contract/session-env';

// session-env: the wrapper forwards `env` verbatim — the core owns validation
// (allow-list, names, bounds), so the frontend neither filters nor rewrites it.
it('forwards an optional env map to session_create unchanged', async () => {
  const env = { HAMEAU_CONTROL: 'answer', HAMEAU_MISSION: 'm-1' };
  await sessionCreate({ cwd: '/repo', name: 'n', env });
  expect(invoke).toHaveBeenLastCalledWith('session_create', { cwd: '/repo', name: 'n', env });
  await sessionCreate({ cwd: '/repo', name: 'n' });
  expect(invoke).toHaveBeenLastCalledWith('session_create', { cwd: '/repo', name: 'n' });
});

it('mirrors the core allow-list exactly', () => {
  expect(SESSION_ENV_KEY_PREFIXES).toEqual(['HAMEAU_']);
});

it('types env values as strings only', () => {
  // @ts-expect-error — a number is not a valid env value
  void (() => sessionCreate({ cwd: '/repo', name: 'n', env: { HAMEAU_X: 1 } }));
});
