// FRAN-62: the density choice — per session, persisted, falling back to the global default.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DENSITY_DEFAULT_KEY, DENSITY_SESSIONS_KEY, otherDensity, parseDensity, parseSessionDensities, resolveDensity } from './densityStore';

function mockStorage(seed: Record<string, string> = {}) {
  const state = { store: { ...seed } };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in state.store ? state.store[k] : null),
    setItem: (k: string, v: string) => {
      state.store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete state.store[k];
    },
  });
  return state;
}

async function freshStore() {
  vi.resetModules();
  return (await import('./densityStore')).useDensityStore;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parsing', () => {
  it('accepts only the two densities', () => {
    expect(parseDensity('focus')).toBe('focus');
    expect(parseDensity('detailed')).toBe('detailed');
    expect(parseDensity('Detailed')).toBeNull();
    expect(parseDensity(null)).toBeNull();
  });

  it('drops garbled maps and entries instead of throwing', () => {
    expect(parseSessionDensities(null)).toEqual({});
    expect(parseSessionDensities('{nope')).toEqual({});
    expect(parseSessionDensities('[1]')).toEqual({});
    expect(parseSessionDensities('{"a":"detailed","b":"loud","c":3}')).toEqual({ a: 'detailed' });
  });

  it('flips', () => {
    expect(otherDensity('focus')).toBe('detailed');
    expect(otherDensity('detailed')).toBe('focus');
  });
});

describe('resolveDensity', () => {
  it("prefers the session's own choice, else the global default", () => {
    const state = { defaultDensity: 'detailed' as const, sessions: { s1: 'focus' as const } };
    expect(resolveDensity(state, 's1')).toBe('focus');
    expect(resolveDensity(state, 's2')).toBe('detailed');
    expect(resolveDensity(state, null)).toBe('detailed');
  });
});

describe('useDensityStore', () => {
  it('defaults to Focus with nothing stored', async () => {
    mockStorage();
    const store = await freshStore();
    expect(store.getState().defaultDensity).toBe('focus');
    expect(store.getState().sessions).toEqual({});
  });

  it('survives a restart: a toggled session and the default are read back', async () => {
    const storage = mockStorage();
    let store = await freshStore();
    expect(store.getState().toggleSessionDensity('s1')).toBe('detailed');
    store.getState().setDefaultDensity('detailed');
    expect(storage.store[DENSITY_SESSIONS_KEY]).toBe('{"s1":"detailed"}');
    expect(storage.store[DENSITY_DEFAULT_KEY]).toBe('detailed');

    store = await freshStore(); // a fresh module graph = a relaunch reading storage
    expect(resolveDensity(store.getState(), 's1')).toBe('detailed');
    expect(store.getState().defaultDensity).toBe('detailed');
  });

  it('records nothing for an untouched session, so it follows a later default change', async () => {
    mockStorage();
    const store = await freshStore();
    store.getState().setDefaultDensity('detailed');
    expect(resolveDensity(store.getState(), 'never-toggled')).toBe('detailed');
    store.getState().setDefaultDensity('focus');
    expect(resolveDensity(store.getState(), 'never-toggled')).toBe('focus');
  });

  it('toggles from what the session resolves to, not from a stored value', async () => {
    mockStorage({ [DENSITY_DEFAULT_KEY]: 'detailed' });
    const store = await freshStore();
    expect(store.getState().toggleSessionDensity('s1')).toBe('focus');
    expect(store.getState().toggleSessionDensity('s1')).toBe('detailed');
  });

  it('keeps working in memory when storage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    const store = await freshStore();
    expect(store.getState().toggleSessionDensity('s1')).toBe('detailed');
    expect(resolveDensity(store.getState(), 's1')).toBe('detailed');
  });
});
