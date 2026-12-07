# cohorte-native-v4 — validation run (2026-12-07)

Run of PR #210 (`a364742`) at `origin/main` `23deec9` (v0.82.0) on macOS (Darwin 27.2,
Apple Silicon), against the real `cohorte` CLI **4.2.0** (npm global), in a throw-away
project. Nothing ran against a real Cohorte project or a real `~/.claude*`.

## How it was run

- **Suites** (worktree of `origin/main`, `npm ci` first):
  - `cd src-tauri && cargo test --quiet` → **2346 passed, 0 failed, 6 ignored** (+ 7/7 secondary target).
  - `npm test -- --reporter=dot` → **4219 passed, 1 failed, 1 skipped**. The failure is
    `scripts/capture/no-demo.test.mjs` ("dist/assets is missing — run `npm run build`"): after
    `npm run build` it passes (2/2). Not a defect, an ordering requirement of that check.
  - `npx tsc --noEmit` → clean. `npm run build` → ok. `npx tauri build --debug --bundles app
    --config src-tauri/tauri.dev.conf.json` → `Francois Dev.app` built.
- **Live checks**: `src-tauri/src/cohorte/live_tests.rs` (`#[ignore]`d, env-gated) drives
  Francois's own code — `actions::argv` / `decision_argv`, `cli::Plan` + `cli::run_program`,
  the `documents` parsers, `commands::classify_exit`, the confirmation PTY of `confirm::start`
  — against a sandbox built by `scripts/cohorte-live/sandbox.mjs` from Cohorte's own
  stand-ins (a fake `claude` that never calls a model, a fake `gh`, a temp home whose
  `.claude` is the `CLAUDE_CONFIG_DIR`). Reproduce:

  ```sh
  eval "$(node scripts/cohorte-live/sandbox.mjs --cohorte-repo ~/dev-perso/cohorte)"
  cd src-tauri && cargo test cohorte::live_tests -- --ignored --nocapture --test-threads=1
  ```

  Result: **3 passed**. Journal below (sandbox path replaced by `<sandbox>`).
- The same flow was also walked by hand with the CLI (exact argv Francois builds) through
  CP3 approve → PR (fake `gh`) → merge → CP4 accept, all at a PTY typing `yes`: every
  person-only decision exited 0 with `yes`, 5 from a pipe, 5 with an empty answer.
- **Not done: the live app.** The webview could not be driven from this environment, so no
  criterion about what the window *shows* was observed. Those stay unticked below with what
  was verified instead; §"Manual pass" lists the clicks that would close them.

## Journal

Recorded on `origin/main` before the fixes. On top of the fix stack (Reframe confirmed, note required) the live run still passes 3/3: CP1 is approved with a typed note, and a relayed reframe is refused before any spawn.

```
LIVE | detect main | Detected root Some("<sandbox>") worktree None cli Some(CliInfo { version: "4.2.0", path: "~/.nvm/versions/node/v24.21.0/bin/cohorte" })
LIVE | detect worktree | Detected root Some("<sandbox>") worktree Some(true)
LIVE | detect absent | CliMissing
LIVE | detect fake 3.0.0 | parsed Some("3.0.0") | CliIncompatible
LIVE | detect fake 5.0.0 | parsed Some("5.0.0") | CliIncompatible
LIVE | detect fake 4.2.0 | parsed Some("4.2.0") | Detected
LIVE | CP0 typed yes | cohorte ticket move driven-elsewhere backlog | pty exit 0 | inputs ["yes"] | last line: driven-elsewhere: validate → backlog
LIVE | take | cohorte take driven-elsewhere --detach --json --no-interactive --project <sandbox> | exit 0 | classified Ok(())
LIVE | until CP1 | after 2845 ms | waiting Checkpoint word "cp1" reason Some("the plan is ready")
LIVE | until a foreign driver | after 951 ms | waiting Elsewhere word "elsewhere" reason None
LIVE | status while a terminal drives | waiting Elsewhere driver Some(Driver { by: "terminal", pid: 43056 })
LIVE | reply to the lead while driven elsewhere | cohorte lead driven-elsewhere --note=hi --detach --json --no-interactive --project <sandbox> | exit 4 | classified Err("CohorteDrivenElsewhere")
LIVE | driven elsewhere | CohorteDrivenElsewhere Some(Object {"by": String("terminal"), "pid": Number(43056)})
LIVE | CP0 empty answer | cohorte ticket move export-appointments-as-csv backlog | pty exit 5 | inputs [""] | last line: error: not confirmed — nothing was done
LIVE | CP0 typed yes | cohorte ticket move export-appointments-as-csv backlog | pty exit 0 | inputs ["yes"] | last line: export-appointments-as-csv: validate → backlog
LIVE | take | cohorte take export-appointments-as-csv --detach --json --no-interactive --project <sandbox> | exit 0 | classified Ok(())
LIVE | until CP1 | after 2326 ms | waiting Checkpoint word "cp1" reason Some("the plan is ready")
LIVE | approve CP1 | cohorte checkpoint export-appointments-as-csv approve --note=approved from Francois (no comment) [before fix/cohorte-relay-own-words] --detach --json --no-interactive --project <sandbox> | exit 0 | classified Ok(())
LIVE | until CP2 | after 7648 ms | waiting Checkpoint word "cp2" reason Some("fix asks: Should the export require the admin role? — a security question is answered only at the terminal that runs it: run `cohorte autopilot export-appointments-as-csv` in a terminal")
LIVE | CP2 document | questions None
LIVE | reframe CP2 (relayed) | cohorte checkpoint export-appointments-as-csv reframe --note=narrow it --detach --json --no-interactive --project <sandbox> | exit 5 | classified Err("CohortePersonOnly")
LIVE | reframe relayed | Err(CohortePersonOnly)
LIVE | continue CP2 | cohorte checkpoint export-appointments-as-csv continue --note=Yes, admin only --detach --json --no-interactive --project <sandbox> | exit 0 | classified Ok(())
LIVE | after CP2 continue | waiting Checkpoint word "cp2" | checkpoint reopened true
LIVE | answer at a terminal | cohorte autopilot <t> | pty exit -1 | inputs ["continue", "1"] | last line: approve | correct | abandon [note]:
LIVE | until CP3 | after 283 ms | waiting Checkpoint word "cp3" reason Some("review and verification are clean — ready to ship")
LIVE | reached CP3 via terminal | pty exit -1 | reason Some("review and verification are clean — ready to ship")
LIVE | doctor | exit 1 | summary HealthSummary { ok: 0, warn: 2, bad: 4, skip: 8 } | non-ok with fix 6
LIVE | metrics | exit 0 | costUsd 0 | commands 0
test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 2352 filtered out; finished in 42.64s
```

## Criteria (§9)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | detected + CLI version, main checkout and linked worktree | core ✓, screen not seen | journal `detect main` / `detect worktree` (4.2.0, `viaWorktree: true`, root = main checkout) |
| 2 | absent / 3.0.0 / 5.0.0 → matching state, no poll | core ✓, screen not seen | journal `detect absent|fake *`; the poller starts only on `Detected` (`commands.rs` `resolve` → `poller::ensure_running`) |
| 3 | CP2 question under WAITING ON YOU + notify ≤ 3 s | core ✓ (CP2 seen on the next 3 s status poll), screen not seen | journal `until CP2`; front: `cohorteFeed.test.ts` "a transition into a question notifies once", `linkage.test.ts` rosterModel. **But see defect D1**: a CP2 that Cohorte parks for a *security* question cannot be answered from the card |
| 4 | each relayed action = one argv-only call, view updates | partial | live: New ticket, Take, Approve (CP1), Continue (CP2) = one call each, exit 0; Reply (lead) live only on the exit-4 path; Correct / Autopilot not run live. **Reframe fails (defect D2)** |
| 5 | person-only decisions in the card's PTY; nothing typed → nothing reaches it | ✓ | journal `CP0 empty answer` (exit 5, inputs `[""]`) / `CP0 typed yes` (exit 0); PTY input log asserted before each input; `confirm-guard.test.ts` (single caller); CP3/merge/accept by hand |
| 6 | exit 4 → read-only "Driven by" card | core ✓, screen not seen | journal `driven elsewhere`: exit 4 → `COHORTE_DRIVEN_ELSEWHERE {by: terminal, pid}`; status derives `elsewhere` with the driver |
| 7 | no `COHORTE_RUN_ID`, the account's `CLAUDE_CONFIG_DIR` | ✓ | `cli.rs` `the_built_command_drops_the_run_id_and_sets_the_account_dir`, `a_spawned_child_sees_the_scrubbed_environment` (green) |
| 8 | each actions-menu item → session whose first message is the command | front unit ✓, screen not seen | `actions.test.ts` "every menu item sends exactly its command" |
| 9 | Settings shows doctor's non-ok checks with fix + 30-day cost | core ✓ on real output, screen not seen | journal `doctor` (exit 1, document wins, 6 non-ok with a fix) and `metrics`; `settings.test.ts` |
| 10 | plugin panels hidden when native is detected | front unit ✓, screen not seen | `plugin.test.ts` (FR-40) |
| 11 | parsers pass on fixtures and ignore an unknown field | ✓ | `documents.rs` fixture tests + `an_added_unknown_field_is_ignored`; and every real 4.2.0 document in the journal parsed |

WSL follow-ups (spec, Remediation "Fix 2 follow-ups"): **not testable on macOS**. Reading the
code, both look implemented (`detect::probe_cli_for` routes a WSL root through `wsl.exe`;
`cli::missing_in_distro` maps exit 127 to `COHORTE_CLI_MISSING`, with unit tests
`a_wsl_root_probes_its_version_through_wsl_exe`, `exit_127_is_cli_missing_on_a_wsl_target_only`),
but they are unticked and were never run on a Windows + WSL machine.

## Defects found

- **D1 — a CP2 parked for a security / irreversible / cost question loops.** A detached
  drive cannot ask such a question, so Cohorte parks the feature at CP2 with the reason "…
  is answered only at the terminal that runs it: run `cohorte autopilot <id>` in a
  terminal" and no structured question (`waiting: []`). The card offers Continue; the relay
  exits 0, the drive re-runs, asks again and re-parks (journal: `after CP2 continue`,
  checkpoint reopened). Only `cohorte autopilot <id>` at a real terminal gets past it
  (journal `answer at a terminal` → CP3). Fix proposed on `fix/cohorte-cp2-terminal-question`.
- **D2 — Reframe (CP2) is relayed but Cohorte only takes it at a terminal.** `cohorte`
  4.2.0 relays `cp1 approve|reply` and `cp2 continue|correct` only; reframe from a pipe exits
  5 (journal `reframe CP2 (relayed)` → `COHORTE_PERSON_ONLY`, logged as "contract bug").
  Also, the card says Reframe's note is optional while the core rejects an empty one. Fix on
  `fix/cohorte-cp2-reframe-person-only` (Reframe becomes a person-only decision in the PTY).

## Questions for Antoine (not defects)

- **Approve without a note.** With no note typed, the core sends
  `--note=approved from Francois (no comment)`. Cohorte asks a relay for "the developer's
  own words"; the click *is* the developer's, but the words are Francois's. Keep, or require
  a note / send a neutral marker Cohorte could recognise?
- **`autopilot --detach` while a terminal drives** printed `▶ build · sonnet` before
  answering exit 4 (manual run). Worth a look on Cohorte's side.
- The spec says `status: shipped` while its criteria were unticked; with this run it is
  closer to `in-review` until the manual pass below is done.

## Manual pass (to close 1, 2, 3, 6, 8, 9, 10 on screen)

Isolated, so nothing touches a real `~/.claude*` or the installed app's data:

1. `eval "$(node scripts/cohorte-live/sandbox.mjs --cohorte-repo <cohorte checkout>)"`, then
   prepare a feature at CP2 (`ticket create --status validate`, CP0 `yes` at a terminal,
   `take --detach`, `checkpoint <id> approve --note go --detach`).
2. Launch the debug build with `HOME="$FRANCOIS_COHORTE_LIVE_HOME"` so its app data and
   `~/.claude` are the sandbox's; add `$FRANCOIS_COHORTE_LIVE_ROOT` as a project.
3. Check: Settings · Cohorte (detected 4.2.0, doctor list, cost), WAITING ON YOU row +
   notification, the Cohorte tab's waiting card, Tickets tab, Cmd/Ctrl+Shift+C menu, the
   plugin row hidden; then rename `cohorte` off PATH (or point PATH at a fake 3.0.0) and
   reopen: Settings shows the state and `ps` shows no `cohorte` child.

Note: launching `target/debug/francois` directly with an isolated `HOME` showed a blank
window in this run; not investigated (it may need the `.app` bundle or the dev server).
