//! cohorte-native-v4 §9 — live checks against a REAL `cohorte` 1.x CLI.
//!
//! `#[ignore]`d and env-gated: they need a throw-away Cohorte project built by
//! `scripts/cohorte-live/sandbox.mjs` (Cohorte's own fake `claude`, nothing
//! talks to a model, everything is written under a temp home). They drive
//! Francois's OWN code paths — `actions::argv` / `decision_argv`,
//! `cli::Plan` + `cli::run_program`, the `documents` parsers,
//! `commands::classify_exit`, and the confirmation PTY of `confirm::start` —
//! and print a journal line per step (`LIVE | …`) that the spec cites.
//!
//! ```sh
//! npm i -g --prefix /tmp/cohorte-cli @plica/cohorte@1.0.1
//! git clone https://github.com/plica-app/cohorte /tmp/cohorte-src      # its stand-ins only
//! cd src-tauri && cargo test --lib --no-run                            # prints the test binary
//! eval "$(node ../scripts/cohorte-live/sandbox.mjs --cohorte-repo /tmp/cohorte-src)"
//! unset CLAUDE_CONFIG_DIR
//! HOME=$FRANCOIS_COHORTE_LIVE_HOME FRANCOIS_COHORTE_LIVE_PROGRAM=/tmp/cohorte-cli/bin/cohorte \
//!   <test binary> cohorte::live_tests --ignored --nocapture --test-threads=1
//! ```
//!
//! `FRANCOIS_COHORTE_LIVE_PROGRAM` is TEST-ONLY (production code never reads it): without it the
//! `cohorte` of the login-shell PATH runs.
//!
//! Not covered here on purpose: steps that make Cohorte call `gh` (CP3 ship,
//! merge). The login-shell PATH that every spawn gets is put in FRONT of the
//! process PATH, so the sandbox's fake `gh` would lose to a real one.

use super::actions::{self, Action, Decision};
use super::commands::{classify_exit, timeout_for};
use super::confirm::{self, ConfirmSlots, Sink, StartSpec};
use super::detect::{self, CliProbe};
use super::documents::{self, StatusDoc};
use super::{cli, ticket_run, DetectState, Event, WaitingCode};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Sandbox {
    root: String,
    config: String,
    program: PathBuf,
}

fn sandbox() -> Option<Sandbox> {
    let root = std::env::var("FRANCOIS_COHORTE_LIVE_ROOT").ok()?;
    let config = std::env::var("FRANCOIS_COHORTE_LIVE_CONFIG").ok()?;
    // Never against a real config dir: the flow verbs write under it.
    assert!(
        config.contains("francois-cohorte-live-"),
        "FRANCOIS_COHORTE_LIVE_CONFIG must be a sandbox from sandbox.mjs, got {config}"
    );
    // Test-only: run a specific cohorte (e.g. an unreleased checkout)
    // instead of the one the login-shell PATH resolves.
    let program = match std::env::var("FRANCOIS_COHORTE_LIVE_PROGRAM") {
        Ok(p) if !p.is_empty() => PathBuf::from(p),
        _ => cli::program().expect("`cohorte` on the login-shell PATH"),
    };
    Some(Sandbox {
        root,
        config,
        program,
    })
}

fn journal(step: &str, argv: &[String], exit: i32, note: &str) {
    eprintln!(
        "LIVE | {step} | cohorte {} | exit {exit} | {note}",
        argv.join(" ")
    );
}

impl Sandbox {
    fn flow(&self, args: Vec<String>) -> (cli::Plan, cli::Output) {
        let plan = cli::Plan::flow(&self.root, args, Some(self.config.clone()));
        let out = cli::run_program(&self.program, &plan).expect("cohorte ran");
        (plan, out)
    }

    fn act(&self, step: &str, action: &Action) -> (cli::Output, Result<(), crate::ipc::AppError>) {
        let args = actions::argv(action).expect("a valid action");
        let mut plan = cli::Plan::flow(&self.root, args, Some(self.config.clone()));
        plan.timeout = timeout_for(action, &plan.argv); // as `commands::act` does
        let out = cli::run_program(&self.program, &plan).expect("cohorte ran");
        let doc = documents::parse_action(&out.stdout, None, 0);
        let classified = classify_exit(out.exit, &out.stderr, &plan.argv, &doc);
        journal(
            step,
            &plan.argv,
            out.exit,
            &format!(
                "classified {:?}",
                classified.as_ref().map_err(|e| format!("{:?}", e.code))
            ),
        );
        (out, classified)
    }

    fn status(&self, ticket: &str) -> StatusDoc {
        let (plan, out) = self.flow(vec!["autopilot".into(), ticket.into(), "--status".into()]);
        assert_eq!(out.exit, 0, "--status exits 0: {}", out.stderr);
        let doc = documents::parse_status(&out.stdout, None, 0).expect("status parses");
        let _ = plan;
        doc
    }

    /// Poll `--status` like the poller does (FR-7: 3 s; faster here) until
    /// `pred` holds. Returns the matching document and the time it took.
    fn until(&self, ticket: &str, what: &str, pred: impl Fn(&StatusDoc) -> bool) -> StatusDoc {
        let start = Instant::now();
        loop {
            let d = self.status(ticket);
            if pred(&d) {
                eprintln!(
                    "LIVE | until {what} | after {} ms | waiting {:?} word {:?} reason {:?}",
                    start.elapsed().as_millis(),
                    d.state.waiting.code,
                    d.state.waiting.word,
                    d.state.waiting.reason
                );
                return d;
            }
            assert!(
                start.elapsed() < Duration::from_secs(60),
                "timed out waiting for {what}: last waiting {:?} phase {}",
                d.state.waiting,
                d.state.feature.phase
            );
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    /// A person-only decision through the SAME PTY path the card uses.
    fn confirm(
        &self,
        step: &str,
        decision: &Decision,
        typed: &[&str],
    ) -> (i64, String, Vec<String>) {
        let (argv, shown) = actions::decision_argv(decision, &self.root).expect("valid decision");
        self.pty(step, argv, &shown, typed, None)
    }

    /// `settled`: for a foreground drive that keeps asking (it never exits on
    /// its own), stop once it holds, killing the PTY (exit reported as -1).
    fn pty(
        &self,
        step: &str,
        argv: Vec<String>,
        shown: &str,
        typed: &[&str],
        settled: Option<&dyn Fn() -> bool>,
    ) -> (i64, String, Vec<String>) {
        let slots = Arc::new(ConfirmSlots::default());
        let events: Arc<Mutex<Vec<Event>>> = Arc::default();
        let sink_events = events.clone();
        let sink: Sink = Arc::new(move |e| sink_events.lock().unwrap().push(e));
        let spec = StartSpec {
            root: self.root.clone(),
            cwd: Some(PathBuf::from(&self.root)),
            program: self.program.clone(),
            argv,
            config_dir: Some(self.config.clone()),
            path_env: crate::process_util::login_shell_path_env(),
            wslenv: None,
        };
        let pty = confirm::start(&slots, spec, sink, Duration::from_secs(60)).expect("pty");
        let output = |events: &Arc<Mutex<Vec<Event>>>| -> String {
            events
                .lock()
                .unwrap()
                .iter()
                .filter_map(|e| match e {
                    Event::ConfirmOutput { chunk, .. } => Some(chunk.clone()),
                    _ => None,
                })
                .collect()
        };
        let exited = |events: &Arc<Mutex<Vec<Event>>>| -> Option<i64> {
            events.lock().unwrap().iter().find_map(|e| match e {
                Event::ConfirmExited { exit_code, .. } => Some(*exit_code),
                _ => None,
            })
        };
        for (n, line) in typed.iter().enumerate() {
            // Type only once the CLI has asked (as a person would), and never
            // before anything was asked (FR-16: nothing reaches the PTY first).
            let start = Instant::now();
            let asked = |s: &str| s.matches(':').count() > n || s.contains("yes");
            while !asked(&output(&events)) && exited(&events).is_none() {
                assert!(
                    start.elapsed() < Duration::from_secs(30),
                    "no prompt: {}",
                    output(&events)
                );
                std::thread::sleep(Duration::from_millis(100));
            }
            assert_eq!(
                pty.inputs().len(),
                n,
                "nothing reaches the PTY before it is typed"
            );
            if exited(&events).is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
            pty.send_input(line).expect("typed");
        }
        let start = Instant::now();
        let code = loop {
            if let Some(c) = exited(&events) {
                break c;
            }
            if settled.is_some_and(|f| f()) {
                pty.kill();
                break -1;
            }
            assert!(
                start.elapsed() < Duration::from_secs(60),
                "pty never exited: {}",
                output(&events)
            );
            std::thread::sleep(Duration::from_millis(100));
        };
        let text = output(&events);
        let last = text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim()
            .to_string();
        eprintln!(
            "LIVE | {step} | {shown} | pty exit {code} | inputs {:?} | last line: {last}",
            pty.inputs()
        );
        (code, text, pty.inputs())
    }
}

fn fake_cli(dir: &Path, name: &str, version: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\necho 'cohorte v{version}'\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p
}

/// §9 criteria 1 and 2: detection on the main checkout and a linked worktree;
/// absent / 2.0.0 / the old 4.3.0 read as their own states.
#[test]
#[ignore = "needs a sandbox from scripts/cohorte-live/sandbox.mjs"]
fn live_detection_main_worktree_and_versions() {
    let Some(sb) = sandbox() else { return };
    let out = cli::run_program(&sb.program, &cli::Plan::version_for(&sb.root)).unwrap();
    let version = detect::parse_version(&out.stdout).expect("a version");
    let real = CliProbe::Found {
        version: format!("{}.{}.{}", version.0, version.1, version.2),
        path: sb.program.to_string_lossy().into(),
    };
    let d = detect::detect(&sb.root, |_| real.clone());
    eprintln!(
        "LIVE | detect main | {:?} root {:?} worktree {:?} cli {:?}",
        d.state, d.root, d.via_worktree, d.cli
    );
    assert_eq!(d.state, DetectState::Detected);

    let wt = format!("{}-wt", sb.root);
    let ok = crate::process_util::spawn("git")
        .args([
            "-C", &sb.root, "worktree", "add", "-q", "-b", "live/wt", &wt,
        ])
        .status()
        .unwrap()
        .success();
    assert!(ok, "git worktree add");
    let w = detect::detect(&wt, |_| real.clone());
    eprintln!(
        "LIVE | detect worktree | {:?} root {:?} worktree {:?}",
        w.state, w.root, w.via_worktree
    );
    assert_eq!(w.state, DetectState::Detected);
    assert_eq!(w.via_worktree, Some(true));

    let tmp = std::env::temp_dir().join(format!("francois-live-fake-{}", crate::ids::uuid()));
    std::fs::create_dir_all(&tmp).unwrap();
    let missing = detect::detect(&sb.root, |_| CliProbe::Missing);
    eprintln!("LIVE | detect absent | {:?}", missing.state);
    assert_eq!(missing.state, DetectState::CliMissing);
    for v in ["2.0.0", "4.3.0", "1.4.0"] {
        let bin = fake_cli(&tmp, &format!("cohorte-{v}"), v);
        let out = cli::run_program(&bin, &cli::Plan::version_for(&sb.root)).unwrap();
        let parsed = detect::parse_version(&out.stdout).map(|(a, b, c)| format!("{a}.{b}.{c}"));
        let probe = CliProbe::Found {
            version: parsed.clone().unwrap_or_else(|| "unknown".into()),
            path: bin.to_string_lossy().into(),
        };
        let st = detect::detect(&sb.root, |_| probe).state;
        eprintln!("LIVE | detect fake {v} | parsed {parsed:?} | {st:?}");
        let want = if v == "1.4.0" {
            DetectState::Detected
        } else {
            DetectState::CliIncompatible
        };
        assert_eq!(st, want);
    }
    let _ = std::fs::remove_dir_all(tmp);
}

/// §9 criteria 3–6 and 11 on real documents: relays, the person-only PTY,
/// "driven elsewhere", and the parsers on what the CLI actually prints.
#[test]
#[ignore = "needs a sandbox from scripts/cohorte-live/sandbox.mjs"]
fn live_flow_relays_confirmations_and_waiting_states() {
    let Some(sb) = sandbox() else { return };

    // New ticket (relayed, FR-11): lands in validate (CP0).
    let (out, ok) = sb.act(
        "new ticket",
        &Action::TicketCreate {
            title: "Export appointments as CSV".into(),
            need: Some("The office exports by hand.".into()),
            kind: Some("feature".into()),
            criteria: Some(vec![
                "Given the list, when I export, then I get a CSV".into()
            ]),
            requester: None,
            priority: None,
            parent: None,
            depends_on: None,
            key: None,
        },
    );
    assert!(ok.is_ok());
    let doc = documents::parse_action(&out.stdout, None, 0).unwrap();
    let t = doc.ticket.expect("ticket create prints the ticket").id;
    let (_, lout) = sb.flow(vec!["ticket".into(), "list".into()]);
    let list = documents::parse_ticket_list(&lout.stdout).expect("ticket list parses");
    assert!(list
        .tickets
        .iter()
        .any(|x| x.id == t && x.status == "validate"));

    // CP0 is person-only: nothing typed → refused, nothing done.
    let (code, _, inputs) = sb.confirm(
        "CP0 empty answer",
        &Decision::Cp0 {
            ticket: t.clone(),
            to: "backlog".into(),
        },
        &[""],
    );
    assert_ne!(code, 0);
    assert_eq!(inputs, [""]);
    // CP0 typed yes → accepted (exit 0).
    let (code, _, _) = sb.confirm(
        "CP0 typed yes",
        &Decision::Cp0 {
            ticket: t.clone(),
            to: "backlog".into(),
        },
        &["yes"],
    );
    assert_eq!(code, 0);

    // Take (relayed) → the lead frames → CP1.
    assert!(sb
        .act("take", &Action::Take { ticket: t.clone() })
        .1
        .is_ok());
    let cp1 = sb.until(&t, "CP1", |d| {
        d.state.waiting.code == WaitingCode::Checkpoint
    });
    assert_eq!(cp1.state.waiting.word, "cp1");

    // Approve (CP1, relayed, no note typed).
    let (_, ok) = sb.act(
        "approve CP1",
        &Action::Checkpoint {
            ticket: t.clone(),
            cp: "cp1".into(),
            action: "approve".into(),
            note: Some("Looks right, go".into()),
        },
    );
    assert!(ok.is_ok());
    let cp2 = sb.until(&t, "CP2", |d| {
        d.state.waiting.code != WaitingCode::None && d.state.feature.phase != "freezing"
    });
    eprintln!(
        "LIVE | CP2 document | questions {:?}",
        cp2.state.waiting.questions
    );

    // Reframe (CP2): cohorte relays only continue|correct from a pipe,
    // so Francois no longer relays it at all (it is a `Decision::Cp2Reframe`
    // through the confirmation PTY). The relay is refused before any spawn.
    let relayed = actions::argv(&Action::Checkpoint {
        ticket: t.clone(),
        cp: "cp2".into(),
        action: "reframe".into(),
        note: Some("narrow it".into()),
    });
    eprintln!(
        "LIVE | reframe relayed | refused before spawning: {}",
        relayed.is_err()
    );
    assert!(relayed.is_err());

    // Continue (CP2, relayed) — on a security question the detached drive
    // asks again and parks again: record what the relay achieves.
    let before = cp2
        .state
        .feature
        .checkpoint
        .as_ref()
        .map(|c| c.opened_at.clone());
    let (_, ok) = sb.act(
        "continue CP2",
        &Action::Checkpoint {
            ticket: t.clone(),
            cp: "cp2".into(),
            action: "continue".into(),
            note: Some("Yes, admin only".into()),
        },
    );
    assert!(ok.is_ok());
    std::thread::sleep(Duration::from_secs(6));
    let after = sb.status(&t);
    eprintln!(
        "LIVE | after CP2 continue | waiting {:?} word {:?} | checkpoint reopened {}",
        after.state.waiting.code,
        after.state.waiting.word,
        before
            != after
                .state
                .feature
                .checkpoint
                .as_ref()
                .map(|c| c.opened_at.clone())
    );

    // Answering at a terminal (what Cohorte asks for) through the same PTY.
    std::thread::sleep(Duration::from_secs(1));
    let (code, _, _) = sb.pty(
        "answer at a terminal",
        vec![
            "autopilot".into(),
            t.clone(),
            "--project".into(),
            sb.root.clone(),
        ],
        "cohorte autopilot <t>",
        &["continue", "1"],
        Some(&|| sb.status(&t).state.waiting.word == "cp3"),
    );
    let cp3 = sb.until(&t, "CP3", |d| d.state.waiting.word == "cp3");
    eprintln!(
        "LIVE | reached CP3 via terminal | pty exit {code} | reason {:?}",
        cp3.state.waiting.reason
    );

    // Health + metrics (FR-38) as the core runs them.
    let hp = cli::Plan::report(&sb.root, "doctor", &[], Some(sb.config.clone()));
    let h = cli::run_program(&sb.program, &hp).unwrap();
    let health = documents::parse_health(&h.stdout, 0).expect("doctor --json parses");
    eprintln!(
        "LIVE | doctor | exit {} | summary {:?} | non-ok with fix {}",
        h.exit,
        health.summary,
        health
            .checks
            .iter()
            .filter(|c| c.status != "ok" && c.fix.is_some())
            .count()
    );
    let mp = cli::Plan::report(&sb.root, "metrics", &["--days=30"], Some(sb.config.clone()));
    let m = cli::run_program(&sb.program, &mp).unwrap();
    let metrics = documents::parse_metrics(&m.stdout, 30).expect("metrics --json parses");
    eprintln!(
        "LIVE | metrics | exit {} | costUsd {} | commands {}",
        m.exit,
        metrics.cost_usd,
        metrics.by_command.len()
    );
}

/// §9 criterion 6: exit 4. A terminal drives the feature in the FOREGROUND
/// (an attached `checkpoint approve`, typed by a person): the status document
/// names a foreign driver and a relayed verb is refused with exit 4.
#[test]
#[ignore = "needs a sandbox from scripts/cohorte-live/sandbox.mjs"]
fn live_driven_elsewhere() {
    let Some(sb) = sandbox() else { return };
    let (out, _) = sb.act(
        "new ticket (elsewhere)",
        &Action::TicketCreate {
            title: "Driven elsewhere".into(),
            need: Some("n".into()),
            kind: Some("tech".into()),
            criteria: None,
            requester: None,
            priority: None,
            parent: None,
            depends_on: None,
            key: None,
        },
    );
    let t = documents::parse_action(&out.stdout, None, 0)
        .unwrap()
        .ticket
        .unwrap()
        .id;
    let (code, _, _) = sb.confirm(
        "CP0 typed yes",
        &Decision::Cp0 {
            ticket: t.clone(),
            to: "backlog".into(),
        },
        &["yes"],
    );
    assert_eq!(code, 0);
    assert!(sb
        .act("take", &Action::Take { ticket: t.clone() })
        .1
        .is_ok());
    sb.until(&t, "CP1", |d| d.state.waiting.word == "cp1");

    let slots = Arc::new(ConfirmSlots::default());
    let holder = confirm::start(
        &slots,
        StartSpec {
            root: sb.root.clone(),
            cwd: Some(PathBuf::from(&sb.root)),
            program: sb.program.clone(),
            argv: vec![
                "checkpoint".into(),
                t.clone(),
                "approve".into(),
                "--note".into(),
                "go".into(),
                "--project".into(),
                sb.root.clone(),
            ],
            config_dir: Some(sb.config.clone()),
            path_env: crate::process_util::login_shell_path_env(),
            wslenv: None,
        },
        Arc::new(|_| {}),
        Duration::from_secs(60),
    )
    .unwrap();
    let st = sb.until(&t, "a foreign driver", |d| {
        d.state.waiting.code == WaitingCode::Elsewhere
    });
    eprintln!(
        "LIVE | status while a terminal drives | waiting {:?} driver {:?}",
        st.state.waiting.code, st.state.waiting.driver
    );
    let (_, res) = sb.act(
        "reply to the lead while driven elsewhere",
        &Action::Lead {
            ticket: t.clone(),
            note: "hi".into(),
        },
    );
    holder.kill();
    let err = res.expect_err("exit 4 is a refusal");
    eprintln!("LIVE | driven elsewhere | {:?} {:?}", err.code, err.detail);
    assert_eq!(err.code, crate::ipc::ErrorCode::CohorteDrivenElsewhere);
}

/// cohorte-run: an epic started through `ticket_run::launch` and read back with the poller's own
/// argv and parser. Each CP0 is typed; nothing is shipped.
#[test]
#[ignore = "needs a sandbox from scripts/cohorte-live/sandbox.mjs"]
fn live_run_of_an_epic() {
    let Some(sb) = sandbox() else { return };
    let create = |title: &str, kind: &str, parent: Option<&str>, after: &[&str]| {
        let (out, ok) = sb.act(
            "new ticket (run)",
            &Action::TicketCreate {
                title: title.into(),
                need: Some("Invoices go out by hand.".into()),
                kind: Some(kind.into()),
                criteria: None,
                requester: None,
                priority: None,
                parent: parent.map(str::to_string),
                depends_on: Some(after.iter().map(|s| s.to_string()).collect()),
                key: None,
            },
        );
        assert!(ok.is_ok());
        let doc = documents::parse_action(&out.stdout, None, 0).unwrap();
        doc.ticket.unwrap().id
    };
    let epic = create("Live billing", "epic", None, &[]);
    let model = create("Live model", "tech", Some(&epic), &[]);
    let send = create("Live send", "tech", Some(&epic), &[&model]);
    for ticket in [&model, &send] {
        let cp0 = Decision::Cp0 {
            ticket: ticket.clone(),
            to: "backlog".into(),
        };
        assert_eq!(sb.confirm("CP0 typed yes", &cp0, &["yes"]).0, 0);
    }

    let start = |tickets: &[String]| {
        let args = actions::argv(&Action::Run {
            tickets: tickets.to_vec(),
            parallel: Some(2),
        });
        let plan = cli::Plan::flow(&sb.root, args.unwrap(), Some(sb.config.clone()));
        let (tx, rx) = std::sync::mpsc::channel();
        let t = Instant::now();
        let r = ticket_run::launch(&sb.program, &plan, move || {
            let _ = tx.send(());
        });
        eprintln!(
            "LIVE | run {tickets:?} | {:?} after {} ms",
            r.as_ref().map_err(|e| &e.message),
            t.elapsed().as_millis()
        );
        (r, rx)
    };
    let status = || {
        let (_, out) = sb.flow(vec!["run".into(), epic.clone(), "--status".into()]);
        ticket_run::parse_doc(&out.stdout).expect("a run").run
    };
    let (r, ended) = start(std::slice::from_ref(&epic));
    assert!(r.is_ok());
    ended
        .recv_timeout(Duration::from_secs(60))
        .expect("the run rests once only the developer can move it");
    let run = status();
    eprintln!(
        "LIVE | run at rest | {} running {} | {:?}",
        run.state,
        run.running,
        run.tickets
            .iter()
            .map(|t| (&t.id, &t.state))
            .collect::<Vec<_>>()
    );
    assert_eq!((run.state.as_str(), run.running), ("waiting", false));
    assert_eq!(run.tickets[0].state, "you");
    assert_eq!(run.waiting[0].kind, "cp1");
    assert_eq!(
        (run.tickets[1].state.as_str(), &run.tickets[1].waiting_on),
        ("waiting", &vec![model])
    );

    let (out, _) = sb.act(
        "pause the run",
        &Action::RunControl {
            key: epic.clone(),
            op: "pause".into(),
        },
    );
    let doc = ticket_run::parse_doc(&out.stdout).expect("a run document");
    assert!(doc.applied.is_empty(), "no ticket is in the autopilot");

    let (r, _) = start(&["nothing-here".to_string()]);
    let e = r.unwrap_err();
    assert_eq!(e.code, crate::ipc::ErrorCode::CohorteCliFailed);
    assert!(e.message.contains("nothing-here"), "{}", e.message);

    let version = cli::Plan::version_for(&sb.root);
    let version = cli::run_program(&sb.program, &version).unwrap().stdout;
    if !ticket_run::detaches(Some(&version)) {
        eprintln!("LIVE | no --detach in {version}");
        return;
    }
    let detach = |ticket: &str| {
        let args = actions::argv(&Action::Run {
            tickets: vec![ticket.to_string()],
            parallel: Some(2),
        });
        let plan = cli::Plan::flow(&sb.root, args.unwrap(), Some(sb.config.clone()));
        ticket_run::launch_detached(&sb.program, &plan)
    };
    let doc = detach(&epic).expect("started").expect("a run");
    assert!(doc.run.running && doc.run.key == epic);
    let e = detach(&epic).unwrap_err();
    eprintln!("LIVE | detached twice | {}", e.message);
    assert!(e.message.contains("already being driven"), "{}", e.message);
    assert!(detach("nothing-here")
        .unwrap_err()
        .message
        .contains("nothing-here"));
    // longer than its own loop: it rests on the developer and is still there
    std::thread::sleep(Duration::from_secs(4));
    let run = status();
    eprintln!(
        "LIVE | detached at rest | {} running {}",
        run.state, run.running
    );
    assert_eq!((run.state.as_str(), run.running), ("waiting", true));
    let (out, _) = sb.act(
        "cancel the detached run",
        &Action::RunControl {
            key: epic.clone(),
            op: "cancel".into(),
        },
    );
    assert_eq!(out.exit, 0, "{}", out.stderr);
    let t = Instant::now();
    while status().running {
        assert!(t.elapsed() < Duration::from_secs(20), "cancel ends it");
        std::thread::sleep(Duration::from_millis(300));
    }
    assert_eq!(status().paused, Some(true));
}

/// Points the sandbox's fake `claude` (`COHORTE_CLAUDE_BIN`, inherited by the
/// `cohorte` children and their detached drives) at a wrapper that sleeps
/// `<delay file>` seconds before every STAGE run (`--input-format`; the
/// decider's one-shot calls are not delayed), so a stage stays in flight long
/// enough to pause / resume / cancel it. Restores the variable on drop.
struct SlowStages {
    delay: PathBuf,
    real: String,
}

impl SlowStages {
    fn install(home: &str) -> SlowStages {
        use std::os::unix::fs::PermissionsExt;
        let real = std::env::var("COHORTE_CLAUDE_BIN").expect("the sandbox's fake claude");
        let delay = Path::new(home).join("francois-claude-delay");
        let wrapper = Path::new(home).join("francois-slow-claude.sh");
        let q = |p: &Path| format!("'{}'", p.to_string_lossy().replace('\'', r"'\''"));
        std::fs::write(
            &wrapper,
            format!(
                "#!/bin/sh\nd=$(cat {} 2>/dev/null || echo 0)\ncase \" $* \" in *\" --input-format \"*) sleep \"$d\";; esac\nexec {} \"$@\"\n",
                q(&delay),
                q(Path::new(&real))
            ),
        )
        .unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("COHORTE_CLAUDE_BIN", &wrapper);
        SlowStages { delay, real }
    }

    fn set(&self, secs: u32) {
        std::fs::write(&self.delay, secs.to_string()).unwrap();
    }
}

impl Drop for SlowStages {
    fn drop(&mut self) {
        std::env::set_var("COHORTE_CLAUDE_BIN", &self.real);
    }
}

impl Sandbox {
    /// One drive control through Francois's own argv / plan / parser / exit
    /// classification, as `cohorte_act` runs it.
    fn control(&self, op: &str, ticket: &str) -> documents::ActDoc {
        let action = Action::Control {
            ticket: ticket.into(),
            op: op.into(),
        };
        let (out, classified) = self.act(&format!("control {op}"), &action);
        let doc = documents::parse_action(&out.stdout, None, 0).expect("a control document");
        eprintln!(
            "LIVE | control {op} | reply {:?} | feature phase {:?} | ok {}",
            doc.control,
            doc.feature.as_ref().map(|f| f.feature.phase.clone()),
            classified.is_ok()
        );
        assert!(classified.is_ok(), "{op}: {classified:?}");
        doc
    }
}

/// cohorte-drive-control + the `answerAt` marker.
#[test]
#[ignore = "needs a sandbox from scripts/cohorte-live/sandbox.mjs"]
fn live_drive_controls_and_answer_at() {
    let Some(sb) = sandbox() else { return };
    let (_, lout) = sb.flow(vec!["ticket".into(), "list".into()]);
    let list = documents::parse_ticket_list(&lout.stdout).expect("ticket list parses");
    eprintln!("LIVE | capability | ticket list controls {}", list.controls);
    assert!(list.controls);
    let home = std::env::var("FRANCOIS_COHORTE_LIVE_HOME").expect("sandbox home");
    let slow = SlowStages::install(&home);
    slow.set(0);

    let (out, ok) = sb.act(
        "new ticket (drive control)",
        &Action::TicketCreate {
            title: "Remind patients".into(),
            need: Some("They forget their appointments.".into()),
            kind: Some("feature".into()),
            criteria: Some(vec!["a reminder is sent".into()]),
            requester: None,
            priority: None,
            parent: None,
            depends_on: None,
            key: None,
        },
    );
    assert!(ok.is_ok());
    let t = documents::parse_action(&out.stdout, None, 0)
        .unwrap()
        .ticket
        .unwrap()
        .id;
    let cp0 = Decision::Cp0 {
        ticket: t.clone(),
        to: "backlog".into(),
    };
    assert_eq!(sb.confirm("CP0 typed yes", &cp0, &["yes"]).0, 0);
    assert!(sb
        .act("take", &Action::Take { ticket: t.clone() })
        .1
        .is_ok());
    sb.until(&t, "CP1", |d| d.state.waiting.word == "cp1");

    // The build will sit in flight for 20 s: room to pause, resume and cancel.
    slow.set(20);
    let cp1 = Action::Checkpoint {
        ticket: t.clone(),
        cp: "cp1".into(),
        action: "approve".into(),
        note: Some("go".into()),
    };
    assert!(sb.act("approve CP1", &cp1).1.is_ok());
    let running = sb.until(&t, "a running autopilot", |d| {
        d.state.feature.phase == "autopilot" && d.state.waiting.code == WaitingCode::None
    });
    eprintln!(
        "LIVE | running | controls {} | control {:?} | drive running {:?}",
        running.state.controls,
        running.state.control,
        running.state.drive.as_ref().map(|d| d.running)
    );
    assert!(running.state.controls, "the buttons would show");
    assert_eq!(running.state.control, Some(None), "nothing pending yet");

    let pause = sb.control("pause", &t);
    assert_eq!(
        pause.control.as_ref().map(|c| c.state.as_str()),
        Some("requested")
    );
    let st = sb.status(&t);
    eprintln!(
        "LIVE | status after pause | phase {} | control {:?}",
        st.state.feature.phase, st.state.control
    );
    assert_eq!(st.state.feature.phase, "autopilot");
    assert_eq!(
        st.state
            .control
            .as_ref()
            .and_then(|c| c.as_ref())
            .map(|c| c.action.as_str()),
        Some("pause")
    );

    let resume = sb.control("resume", &t);
    assert_eq!(
        resume.control.as_ref().map(|c| c.state.as_str()),
        Some("withdrawn")
    );
    let st = sb.status(&t);
    eprintln!(
        "LIVE | status after resume | phase {} | control {:?}",
        st.state.feature.phase, st.state.control
    );
    assert_eq!(st.state.control, Some(None));

    let cancel = sb.control("cancel", &t);
    assert_eq!(
        cancel.control.as_ref().map(|c| c.state.as_str()),
        Some("applied")
    );
    let f = cancel.feature.expect("the cancelled feature");
    assert_eq!(
        (f.waiting.code, f.waiting.word.as_str()),
        (WaitingCode::Checkpoint, "cp2")
    );
    slow.set(0);

    // Not in the autopilot any more: exit 1 with a `cohorte.error/1` on stdout,
    // whose message is what the card shows.
    let (out, res) = sb.act(
        "pause at CP2",
        &Action::Control {
            ticket: t.clone(),
            op: "pause".into(),
        },
    );
    let err = res.expect_err("exit 1");
    eprintln!(
        "LIVE | pause at CP2 | exit {} | message {:?}",
        out.exit, err.message
    );
    assert_eq!(out.exit, 1);
    assert!(!err.message.starts_with("error:"), "{}", err.message);

    // CP2 continue → build again → review (REVISE) → fix asks a security
    // question, which a detached drive parks at CP2 for a terminal.
    let cont = Action::Checkpoint {
        ticket: t.clone(),
        cp: "cp2".into(),
        action: "continue".into(),
        note: Some("go on".into()),
    };
    assert!(sb.act("continue CP2", &cont).1.is_ok());
    let q = sb.until(&t, "a terminal-only CP2", |d| {
        d.state.waiting.answer_at.is_some()
    });
    eprintln!(
        "LIVE | terminal-only CP2 | word {} | answerAt {:?} | reason {:?}",
        q.state.waiting.word, q.state.waiting.answer_at, q.state.waiting.reason
    );
    assert_eq!(q.state.waiting.word, "cp2");
    assert_eq!(q.state.waiting.answer_at.as_deref(), Some("terminal"));
}
