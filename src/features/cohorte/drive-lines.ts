// FRAN-78 (CL-3) — the drive's tail read line by line, as pure data. Each line
// is typed by its prefix (header, step, speaker, decision, error) and keeps its
// exact `raw` text, so Readable never loses a line Raw shows (blank lines aside).
// Figma C1 421:44610 / C2 421:45062, block "Agent output".

import { create } from 'zustand';

export interface DriveDecision {
  question: string;
  answer: string;
  /** the trailing `(…)` — where the answer came from; null when the line names none */
  source: string | null;
}

export type DriveLine =
  | { kind: 'header'; raw: string; verb: string; args: string; at: string | null }
  | { kind: 'step'; raw: string; name: string; model: string | null }
  | { kind: 'speaker'; raw: string; who: string; text: string; decision: DriveDecision | null }
  | ({ kind: 'decision'; raw: string } & DriveDecision)
  | { kind: 'error'; raw: string; text: string }
  | { kind: 'plain'; raw: string; text: string };

const HEADER = /^# cohorte (\S+)(.*)$/;
const STEP = /^▶ (.+?)(?: · (.+))?$/;
const ERROR = /^error:\s*(.*)$/i;
const SPEAKER = /^([a-z][\w-]*): (.+)$/;
const ARROW = ' → ';
const TRAILING_PAREN = /^(.+?) \(([^()]+)\)$/;
/** Flags that say how the CLI was driven, not what it was asked to do. */
const DROP_FLAG = new Set(['--no-interactive']);
const DROP_WITH_VALUE = new Set(['--project']);

function headerArgs(rest: string): string {
  const out: string[] = [];
  const words = rest.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (DROP_FLAG.has(w)) continue;
    if (DROP_WITH_VALUE.has(w)) {
      i++;
      continue;
    }
    if ([...DROP_WITH_VALUE].some((f) => w.startsWith(`${f}=`))) continue;
    out.push(w);
  }
  return out.join(' ');
}

/** `<question> → <answer> (<source>)`; null when the text has no arrow. */
export function parseDecision(text: string): DriveDecision | null {
  const at = text.indexOf(ARROW);
  if (at <= 0) return null;
  const question = text.slice(0, at).trim();
  const rest = text.slice(at + ARROW.length).trim();
  if (!question || !rest) return null;
  const m = TRAILING_PAREN.exec(rest);
  // "(Recommended)" belongs to the option's label, not to where the answer came from
  if (m && !/^recommended$/i.test(m[2].trim())) return { question, answer: m[1].trim(), source: m[2].trim() };
  return { question, answer: rest, source: null };
}

export function parseDriveLine(raw: string): DriveLine {
  const line = raw.trim();
  const h = HEADER.exec(line);
  if (h) {
    const cut = h[2].lastIndexOf(' — ');
    const at = cut >= 0 ? h[2].slice(cut + 3).trim() || null : null;
    return { kind: 'header', raw, verb: h[1], args: headerArgs(cut >= 0 ? h[2].slice(0, cut) : h[2]), at };
  }
  const e = ERROR.exec(line);
  if (e) return { kind: 'error', raw, text: e[1] };
  const s = STEP.exec(line);
  if (s) return { kind: 'step', raw, name: s[1].trim(), model: s[2]?.trim() || null };
  const who = SPEAKER.exec(line);
  if (who) return { kind: 'speaker', raw, who: who[1], text: who[2], decision: parseDecision(who[2]) };
  const d = parseDecision(line);
  if (d) return { kind: 'decision', raw, ...d };
  return { kind: 'plain', raw, text: line };
}

/** The tail as typed lines, oldest first; blank lines are dropped, nothing else is. */
export function parseDriveTail(tail: readonly string[]): DriveLine[] {
  return tail.filter((l) => l.trim() !== '').map(parseDriveLine);
}

export const COMPACT_LINES = 3;

/** The session panel's compact form (CL-6): the last three readable lines. The header is the section's caption there. */
export function compactLines<L extends { kind: string }>(lines: readonly L[], n = COMPACT_LINES): L[] {
  return lines.filter((l) => l.kind !== 'header').slice(-n);
}

export type SpeakerHue = 'purple' | 'teal' | 'blue' | 'slate' | 'clay' | 'purple-soft';
const HUES: readonly SpeakerHue[] = ['purple', 'teal', 'blue', 'slate', 'clay', 'purple-soft'];
const KNOWN: Record<string, SpeakerHue> = { lead: 'purple', decider: 'teal' };

/** A colour per speaker name that never changes between renders or sessions. */
export function speakerHue(name: string): SpeakerHue {
  if (KNOWN[name]) return KNOWN[name];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

// ── Readable | Raw — one app-wide choice, window chrome, so it lives in localStorage.

export type TailMode = 'readable' | 'raw';
export const TAIL_MODE_KEY = 'francois.cohorte.tailMode';

export function parseTailMode(raw: unknown): TailMode | null {
  return raw === 'readable' || raw === 'raw' ? raw : null;
}

function readMode(): TailMode {
  try {
    return parseTailMode(localStorage.getItem(TAIL_MODE_KEY)) ?? 'readable';
  } catch {
    return 'readable';
  }
}

export const useTailModeStore = create<{ mode: TailMode; setMode: (m: TailMode) => void }>((set) => ({
  mode: readMode(),
  setMode: (mode) => {
    try {
      localStorage.setItem(TAIL_MODE_KEY, mode);
    } catch {
      /* the in-memory choice still holds for this run */
    }
    set({ mode });
  },
}));
