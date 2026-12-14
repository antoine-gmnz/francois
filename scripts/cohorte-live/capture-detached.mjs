#!/usr/bin/env node
// Local-only (never run by CI): records `cohorte run --detach` and the `jira` of `ticket list`, which
// came with cohorte 1.2.0, as the fixtures of src-tauri/src/cohorte/fixtures/v1.2.0/.
//
//   npm i --prefix /tmp/cohorte-120 @plica/cohorte@1.2.0
//   git clone https://github.com/plica-app/cohorte /tmp/cohorte-src     (its stand-ins only)
//   HOME=<an empty folder> node scripts/cohorte-live/capture-detached.mjs --cohorte-repo /tmp/cohorte-src \
//     --cohorte-cli /tmp/cohorte-120/node_modules/@plica/cohorte --out src-tauri/src/cohorte/fixtures/v1.2.0
//
// Same rules as capture.mjs: a throw-away home, a fake `claude`, tickets put in the backlog through
// cohorte's own engine, and no person's decision (nothing is shipped or merged).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) {
    console.error("usage: capture-detached.mjs --cohorte-repo <checkout> --cohorte-cli <installed package> --out <dir>");
    process.exit(2);
  }
  return resolve(process.argv[i + 1]);
};
const [repo, pkg, out] = ["--cohorte-repo", "--cohorte-cli", "--out"].map(arg);
const require = createRequire(import.meta.url);
for (const k of Object.keys(process.env)) if (/^(CLAUDE|COHORTE|HAMEAU)/.test(k)) delete process.env[k];
const { standIns } = await import(pathToFileURL(join(repo, "scripts", "ci", "flow-standins.mjs")).href);
const s = standIns("francois-cohorte-live-");
const env = { ...process.env, HOME: s.home, CLAUDE_CONFIG_DIR: s.globalDir, COHORTE_CLAUDE_BIN: s.fake, COHORTE_NO_VERSION_CHECK: "1", COHORTE_HAMEAU: "0" };

const json = (...a) => {
  const argv = [join(pkg, "bin", "cli.js"), ...a, "--json", "--no-interactive", "--project", s.proj];
  const r = spawnSync(process.execPath, argv, { cwd: s.proj, env, input: "", encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) throw new Error(`${a.join(" ")}: exit ${r.status}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
};
mkdirSync(out, { recursive: true });
const save = (name, doc) => {
  const text = [[s.home, "/sandbox"], [pkg, "/cohorte"]].reduce((t, [from, to]) => t.replaceAll(from, to), JSON.stringify(doc, null, 2));
  writeFileSync(join(out, name), text + "\n");
  console.log(`  ${name}`);
};
async function until(what, pred) {
  for (let i = 0; i < 200; i++) {
    const d = json("run", epic, "--status");
    if (pred(d.run)) return d;
    await new Promise((ok) => setTimeout(ok, 300));
  }
  throw new Error(`the run never reached: ${what}`);
}

const pid = require(join(pkg, "lib/registry.js")).add(s.globalDir, s.proj).project.id;
const eng = require(join(pkg, "engine/dist/src/engine.js")).createEngine({ globalDir: s.globalDir, by: "cli" });
const backlog = (t) => eng.flow.createTicket(pid, { status: "backlog", type: "tech", ...t }).id;
const epic = backlog({ title: "Billing", type: "epic", need: "Invoices the office sends today by hand" });
const model = backlog({ title: "Invoice model", parent: epic });
backlog({ title: "Send invoices", parent: epic, dependsOn: [model] });

try {
  save("run-detached.json", json("run", epic, "--parallel", "2", "--detach"));
  // it stays alive while only the developer can move it
  save("run-detached-waiting.json", await until("a rest at CP1", (r) => r.state === "waiting" && r.running));
} finally {
  json("run", epic, "--cancel");
}
save("run-detached-cancelled.json", await until("its end", (r) => !r.running));

const profile = join(s.proj, ".claude", "profile.json");
const p = JSON.parse(readFileSync(profile, "utf8"));
p.tickets = { provider: "jira", jira: { project: "ORB", site: "acme" } };
writeFileSync(profile, JSON.stringify(p));
save("ticket-list-jira.json", json("ticket", "list"));
process.exit(0);
