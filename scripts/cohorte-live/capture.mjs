#!/usr/bin/env node
// Local-only (never run by CI): records what a REAL cohorte 1.x CLI prints, as the fixtures of
// src-tauri/src/cohorte/fixtures/v<version>/.
//
//   npm i -g --prefix /tmp/cohorte-cli @plica/cohorte@1.0.1
//   git clone https://github.com/plica-app/cohorte /tmp/cohorte-src     (its stand-ins only)
//   node scripts/cohorte-live/capture.mjs --cohorte-repo /tmp/cohorte-src \
//     --cohorte-cli /tmp/cohorte-cli/lib/node_modules/@plica/cohorte --out src-tauri/src/cohorte/fixtures/v1.0.1
//
// Everything lives in a throw-away home: no real `claude`, no real `gh`, no real config dir.
//
// What is made up: tickets that are already in the backlog are written through cohorte's own engine
// (as its scripts/test-cli-run.mjs does), because CP0 is a person's decision. Nothing else is: this
// script never types a `yes`, so it has no capture of a ship, a merge, an abandon or a take-over.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) {
    console.error("usage: capture.mjs --cohorte-repo <checkout> --cohorte-cli <installed package> --out <dir>");
    process.exit(2);
  }
  return resolve(process.argv[i + 1]);
};
const repo = arg("--cohorte-repo");
const pkg = arg("--cohorte-cli");
const out = arg("--out");
const require = createRequire(import.meta.url);

for (const k of Object.keys(process.env)) if (/^(CLAUDE|COHORTE|HAMEAU)/.test(k)) delete process.env[k];
const { standIns } = await import(pathToFileURL(join(repo, "scripts", "ci", "flow-standins.mjs")).href);
const s = standIns("francois-cohorte-live-");
writeFileSync(join(s.proj, ".claude", "pipeline.json"), JSON.stringify({ name: "app" }) + "\n");

// A stage holds while `<home>/slow` exists: that is how a running drive is caught in the act.
const slow = join(s.home, "slow");
const claude = join(s.home, "claude-wrapper.js");
writeFileSync(
  claude,
  `#!/usr/bin/env node
const fs = require("fs");
const go = () => fs.existsSync(${JSON.stringify(slow)}) ? setTimeout(go, 100) : (process.argv.splice(1, 1, ${JSON.stringify(s.fake)}), require(${JSON.stringify(s.fake)}));
go();
`,
);
chmodSync(claude, 0o755);
const env = { ...process.env, HOME: s.home, CLAUDE_CONFIG_DIR: s.globalDir, COHORTE_CLAUDE_BIN: claude, COHORTE_NO_VERSION_CHECK: "1", COHORTE_HAMEAU: "0" };

const cli = join(pkg, "bin", "cli.js");
const args = (a) => [cli, ...a, ...(a.includes("--project") || a[0] === "doctor" || a[0] === "metrics" ? [] : ["--project", s.proj])];
const run = (...a) => {
  const r = spawnSync(process.execPath, args(a), { cwd: s.proj, env, input: "", encoding: "utf8", timeout: 120_000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* NDJSON or text */
  }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};
const json = (...a) => run(...a, "--json", "--no-interactive");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const status = (id) => json("autopilot", id, "--status").json;
async function until(id, what, pred) {
  for (let i = 0; i < 300; i++) {
    const d = status(id);
    if (d?.feature && pred(d)) return d;
    await sleep(200);
  }
  throw new Error(`${id} never reached: ${what}\n${JSON.stringify(status(id), null, 1)}`);
}

// No path of this machine in a fixture: the sandbox reads as /sandbox.
// (Any case: `metrics` lowercases the paths it lists.)
const clean = (t) =>
  [[s.home, "/sandbox"], [pkg, "/cohorte"], [process.env.HOME, "/home/me"]].reduce(
    (text, [from, to]) => text.replace(new RegExp(RegExp.escape?.(from) ?? from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), to),
    t,
  );
mkdirSync(out, { recursive: true });
const write = (name, text) => writeFileSync(join(out, name), clean(text).trimEnd() + "\n");
const save = (name, r, exit = 0) => {
  if (r.code !== undefined && r.code !== exit) throw new Error(`${name}: exit ${r.code}, expected ${exit}\n${r.out}\n${r.err}`);
  const doc = r.code === undefined ? r : r.json;
  if (!doc) throw new Error(`${name}: no document\n${r.out}\n${r.err}`);
  write(name, JSON.stringify(doc, null, 2));
  console.log(`  ${name}`);
  return doc;
};

try {
  const { createEngine } = require(join(pkg, "engine/dist/src/engine.js"));
  const pid = require(join(pkg, "lib/registry.js")).add(s.globalDir, s.proj).project.id;
  const eng = createEngine({ globalDir: s.globalDir, by: "cli" });
  const backlog = (t) => eng.flow.createTicket(pid, { status: "backlog", ...t }).id;

  console.log("tickets");
  const login = backlog({ title: "Add login", type: "feature", need: "users sign in", criteria: ["can sign in"] });
  save("ticket-create.json", json("ticket", "create", "--title=Reset password", "--type", "feature", "--status", "validate", "--need=A user who forgot it is locked out", "--criteria=a reset link is emailed"));
  save("take.json", json("take", login, "--no-lead"));
  save("ticket-list.json", json("ticket", "list"));
  const jira = ["ticket", "create", "--title=ORB-412 OAuth state retry", "--status", "validate", "--need=Jira ORB-412", "--type", "bug", "--criteria=a lost state is retried", "--requester=Léa M.", "--priority", "high"];
  save("ticket-create-jira.json", json(...jira));
  save("ticket-create-jira-collision.json", json(...jira));
  save("error-ticket-incomplete.json", json("ticket", "create", "--title=No criteria", "--type", "feature", "--status", "validate", "--need=x"), 1);
  save("error-person-only.json", json("ticket", "move", "reset-password", "backlog"), 5);
  save("error-ticket-missing.json", json("take", "nope"), 1);

  console.log("a lead turn, CP1, the autopilot up to a terminal-only question");
  const csv = backlog({ title: "Export CSV", type: "tech", need: "The office exports by hand" });
  writeFileSync(slow, "");
  save("take-detached.json", json("take", csv, "--detach"));
  save("status-framing.json", await until(csv, "framing", (d) => d.drive?.running && d.feature.phase === "framing"));
  rmSync(slow);
  save("status-cp1.json", await until(csv, "cp1", (d) => d.rest.waiting === "cp1" && !d.drive?.running));
  const approve = (id) => json("checkpoint", id, "approve", "--note=go", "--detach");
  approve(csv);
  save("status-cp2-answer-at-terminal.json", await until(csv, "cp2", (d) => d.rest.waiting === "cp2" && !d.drive?.running));
  save("control-not-running.json", json("autopilot", csv, "--pause"), 1);
  save("autopilot-cp2.json", json("autopilot", csv), 2);

  console.log("drive controls");
  // Approve at CP1, let the build meet its question (the decider answers it), then hold the review.
  const hold = async (id) => {
    approve(id);
    for (let i = 0; i < 2000; i++) {
      const f = eng.flow.features.get(pid, id);
      if (f.decisions.length >= 2) return writeFileSync(slow, "");
      await sleep(5);
    }
    throw new Error(`${id} never met its question`);
  };
  const reviewing = (d) => d.feature.phase === "autopilot" && d.feature.stages.some((x) => x.stage === "review" && x.status === "running");
  const remind = backlog({ title: "Remind patients", type: "tech" });
  json("take", remind, "--detach");
  await until(remind, "cp1", (d) => d.rest.waiting === "cp1" && !d.drive?.running);
  await hold(remind);
  save("status-no-control.json", await until(remind, "a running review", reviewing));
  save("autopilot-elsewhere.json", json("autopilot", remind), 4);
  save("control-pause-requested.json", json("autopilot", remind, "--pause"));
  save("status-pause-pending.json", json("autopilot", remind, "--status"));
  save("ticket-list-running.json", json("ticket", "list"));
  save("control-resume-withdrawn.json", json("autopilot", remind, "--resume"));
  save("control-cancel.json", json("autopilot", remind, "--cancel"));
  rmSync(slow);
  save("status-after-cancel.json", await until(remind, "cancelled", (d) => d.rest.waiting === "cp2" && !d.drive?.running));

  console.log("a driver that dies");
  const lost = backlog({ title: "Lost driver", type: "tech" });
  json("take", lost, "--detach");
  await until(lost, "cp1", (d) => d.rest.waiting === "cp1" && !d.drive?.running);
  await hold(lost);
  const before = await until(lost, "a running review", reviewing);
  process.kill(before.feature.driver.pid, "SIGKILL");
  save("status-lost.json", await until(lost, "lost", (d) => d.rest.waiting === "lost"));
  save("ticket-list-lost.json", json("ticket", "list"));
  write("watch-hello-lost.json", JSON.stringify(JSON.parse(run("watch", "--once", "--json").out.split("\n")[0]), null, 2));
  rmSync(slow);

  console.log("an epic, run");
  const epic = backlog({ title: "Billing", type: "epic", need: "Invoices the office sends today by hand" });
  const model = backlog({ title: "Invoice model", type: "tech", parent: epic });
  backlog({ title: "Customer emails", type: "tech", parent: epic });
  backlog({ title: "Send invoices", type: "tech", parent: epic, dependsOn: [model] });
  const watch = spawn(process.execPath, args(["watch", "--json", "--interval", "200"]), { cwd: s.proj, env });
  let lines = "";
  watch.stdout.on("data", (d) => (lines += d));
  writeFileSync(slow, "");
  // `run` has no --detach: it stays in the foreground until nothing moves without a person (exit 2)
  const child = spawn(process.execPath, args(["run", epic, "--json", "--no-interactive"]), { cwd: s.proj, env, stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((ok) => child.on("exit", ok));
  let st;
  for (let i = 0; i < 100 && st?.json?.run?.tickets.filter((t) => t.state === "running").length !== 2; i++) {
    await sleep(200);
    st = json("run", epic, "--status");
  }
  save("run-running.json", st);
  rmSync(slow);
  console.log(`  run exited ${await ended}`);
  save("run-waiting.json", json("run", epic, "--status"));
  save("run-pause-nothing.json", json("run", epic, "--pause"));
  save("ticket-list-epic.json", json("ticket", "list"));
  await sleep(600);
  watch.kill("SIGTERM");
  write("watch-run.ndjson", lines);
  write("watch-hello-runs.json", JSON.stringify(JSON.parse(run("watch", "--once", "--json").out.split("\n")[0]), null, 2));
  save("error-run-unknown.json", json("run", "nothing-here", "--status"), 1);

  console.log("reports and run records");
  const doctor = run("doctor", s.proj, "--json");
  save("doctor.json", doctor, doctor.code);
  save("metrics.json", run("metrics", s.proj, "--json", "--days=30"));
  const runs = join(s.globalDir, "cohorte-ui", "runs", pid);
  const records = existsSync(runs) ? readdirSync(runs).filter((f) => f.endsWith(".json")) : [];
  for (const f of records) {
    const r = JSON.parse(readFileSync(join(runs, f), "utf8"));
    if (/cohorte-build export-csv/.test(r.command ?? "")) save("run-record-build.json", r);
  }
  console.log(`done — cohorte ${run("version").out.trim()}, sandbox ${s.home}`);
} finally {
  if (existsSync(slow)) rmSync(slow);
}
process.exit(0);
