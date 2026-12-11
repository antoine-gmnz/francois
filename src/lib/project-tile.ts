// FRAN-64 (Figma "Roster Live / Tile" 414:42339) — a project's identity on a roster tile: two
// letters on one of five hues. Pure; src/ui/ProjectTile.tsx draws it.
//
// The hue comes from the project's ID, never its name or its place in a list, so a project keeps
// its colour across restarts, renames and machines. It is identity, not state: the tint stays at
// 16% and the state glyph badged on the corner is the saturated thing.

export const PROJECT_HUES = ['teal', 'clay', 'slate', 'purple', 'blue'] as const;
export type ProjectHue = (typeof PROJECT_HUES)[number];

/** FNV-1a over the id's UTF-16 code units — fixed here so the mapping never moves with a library. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function projectHue(projectId: string): ProjectHue {
  return PROJECT_HUES[hash(projectId) % PROJECT_HUES.length];
}

/** The project's first two letters or digits, lowercased (`orbit` → `or`, `.dotfiles` → `do`). */
export function projectMonogram(name: string): string {
  const chars = Array.from(name).filter((c) => /[\p{L}\p{N}]/u.test(c));
  return chars.length === 0 ? '··' : chars.slice(0, 2).join('').toLowerCase();
}
