#!/usr/bin/env node
// Local-only (never run by CI): builds a throw-away Cohorte project for the
// cohorte-native-v4 live checks (src-tauri/src/cohorte/live_tests.rs).
//
// It reuses Cohorte's own stand-ins (a fake `claude` that never talks to a
// model, a fake `gh`) from a Cohorte checkout, under a fresh temp home, so the
// company-flow verbs write into that sandbox's CLAUDE_CONFIG_DIR and never into
// ~/.claude*. Prints the shell exports the Rust live tests read.
//
//   eval "$(node scripts/cohorte-live/sandbox.mjs --cohorte-repo /tmp/cohorte-src)"
//
// The whole recipe (isolated HOME, the CLI in its own npm prefix) is at the top of live_tests.rs.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const i = process.argv.indexOf("--cohorte-repo");
if (i < 0 || !process.argv[i + 1]) {
  console.error("usage: sandbox.mjs --cohorte-repo <path to a plica-app/cohorte checkout>");
  process.exit(2);
}
const repo = resolve(process.argv[i + 1]);
const { standIns } = await import(pathToFileURL(join(repo, "scripts", "ci", "flow-standins.mjs")).href);
const s = standIns("francois-cohorte-live-");
// Francois's detection (FR-4) needs both markers; `cohorte sync` would write the
// pointer, the stand-ins only write profile.json. Left uncommitted on purpose:
// a linked worktree then lacks it and must resolve to the main checkout.
writeFileSync(join(s.proj, ".claude", "pipeline.json"), JSON.stringify({ name: "app" }) + "\n");

const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
const out = {
  FRANCOIS_COHORTE_LIVE_ROOT: s.proj,
  FRANCOIS_COHORTE_LIVE_CONFIG: s.globalDir,
  FRANCOIS_COHORTE_LIVE_HOME: s.home,
  COHORTE_CLAUDE_BIN: s.fake,
  COHORTE_NO_VERSION_CHECK: "1",
  PATH: `${s.bin}:${process.env.PATH}`,
};
for (const [k, v] of Object.entries(out)) console.log(`export ${k}=${q(v)}`);
