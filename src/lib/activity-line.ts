/**
 * FRAN-68: the activity line in two tones — the verb, then what it acts on. Every verb
 * `activityLabel` writes is one word, so the first space is the seam.
 */
export function splitActivity(line: string): { verb: string; target: string } {
  const text = line.trim();
  const at = text.indexOf(' ');
  return at === -1 ? { verb: text, target: '' } : { verb: text.slice(0, at), target: text.slice(at + 1).trim() };
}
