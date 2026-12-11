// FRAN-62 (TC-14, Figma T2 · Folding rules 391:41346 "Density switch"): the
// transcript's two densities. Focus (the default) folds the work — FRAN-60's
// work line and FRAN-61's turn digests; Detailed is everything open, the layout
// from before Focus existed.
//
// The choice is per session and survives a restart (durable-sessions'
// criterion), so it lives in localStorage like the other per-session UI state
// (session-worktree's dismissed notice) — it is window chrome, not session
// data, so the core never hears of it. A session only gets an entry when the
// user toggles it: an untouched session follows the global default, which
// Settings › Appearance sets.
//
// A standalone zustand store, like notificationsStore: the transcript, the `v`
// shortcut, the palette and Settings all read it, from different features.

import { create } from 'zustand';

export type TranscriptDensity = 'focus' | 'detailed';
export const DEFAULT_DENSITY: TranscriptDensity = 'focus';

export const DENSITY_DEFAULT_KEY = 'francois.density.default';
export const DENSITY_SESSIONS_KEY = 'francois.density.sessions';

/** Only the two exact values are densities; anything else is "no choice recorded". */
export function parseDensity(raw: unknown): TranscriptDensity | null {
  return raw === 'focus' || raw === 'detailed' ? raw : null;
}

/** The per-session map; garbled JSON or entries degrade to "no choice" rather than throwing. */
export function parseSessionDensities(raw: string | null): Record<string, TranscriptDensity> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, TranscriptDensity> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const d = parseDensity(value);
      if (d !== null) out[id] = d;
    }
    return out;
  } catch {
    return {};
  }
}

export function otherDensity(d: TranscriptDensity): TranscriptDensity {
  return d === 'focus' ? 'detailed' : 'focus';
}

/** The session's own choice, else the global default. */
export function resolveDensity(
  state: { defaultDensity: TranscriptDensity; sessions: Readonly<Record<string, TranscriptDensity>> },
  sessionId: string | null,
): TranscriptDensity {
  return (sessionId !== null ? state.sessions[sessionId] : undefined) ?? state.defaultDensity;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore — the in-memory choice still holds for this run */
  }
}

export interface DensityState {
  defaultDensity: TranscriptDensity;
  sessions: Readonly<Record<string, TranscriptDensity>>;
  setDefaultDensity: (d: TranscriptDensity) => void;
  setSessionDensity: (sessionId: string, d: TranscriptDensity) => void;
  /** Flip the session's density (from what it resolves to now); returns the new one. */
  toggleSessionDensity: (sessionId: string) => TranscriptDensity;
}

export const useDensityStore = create<DensityState>((set, get) => ({
  defaultDensity: parseDensity(read(DENSITY_DEFAULT_KEY)) ?? DEFAULT_DENSITY,
  sessions: parseSessionDensities(read(DENSITY_SESSIONS_KEY)),
  setDefaultDensity: (d) => {
    write(DENSITY_DEFAULT_KEY, d);
    set({ defaultDensity: d });
  },
  setSessionDensity: (sessionId, d) => {
    const sessions = { ...get().sessions, [sessionId]: d };
    write(DENSITY_SESSIONS_KEY, JSON.stringify(sessions));
    set({ sessions });
  },
  toggleSessionDensity: (sessionId) => {
    const next = otherDensity(resolveDensity(get(), sessionId));
    get().setSessionDensity(sessionId, next);
    return next;
  },
}));

/** The density a session's transcript renders in — re-renders only when it changes. */
export function useSessionDensity(sessionId: string | null): TranscriptDensity {
  return useDensityStore((s) => resolveDensity(s, sessionId));
}
