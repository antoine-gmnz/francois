use super::*;
use crate::cohorte::watch::{parse_line, Line};

const RUNNING: &str = include_str!("fixtures/v1.0.1/run-running.json");
const WAITING: &str = include_str!("fixtures/v1.0.1/run-waiting.json");
const PAUSE: &str = include_str!("fixtures/v1.0.1/run-pause-nothing.json");
const UNKNOWN: &str = include_str!("fixtures/v1.0.1/error-run-unknown.json");
const HELLO: &str = include_str!("fixtures/v1.0.1/watch-hello-runs.json");
const STREAM: &str = include_str!("fixtures/v1.0.1/watch-run.ndjson");

fn run(doc: &str) -> TicketRun {
    parse_doc(doc).unwrap().run
}

fn titles() -> HashMap<String, String> {
    HashMap::from([("invoice-model".to_string(), "Invoice model".to_string())])
}

#[test]
fn a_running_run_says_what_each_ticket_waits_for() {
    let r = run(RUNNING);
    assert_eq!((r.key.as_str(), r.parallel), ("billing", 2));
    assert_eq!(r.epic.as_ref().unwrap().title, "Billing");
    assert!(r.running && r.state == "running" && !r.is_done());
    let ids: Vec<&str> = r.tickets.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, ["customer-emails", "invoice-model", "send-invoices"]);
    let last = &r.tickets[2];
    assert_eq!((last.state.as_str(), &last.phase), ("waiting", &None));
    assert_eq!(last.waiting_on, ["invoice-model"]);
    assert!(r.will_start("send-invoices") && !r.will_start("other"));
}

#[test]
fn a_resting_run_lists_what_waits_on_the_developer() {
    let r = run(WAITING);
    assert!(!r.running && r.state == "waiting");
    assert!(
        !r.will_start("send-invoices"),
        "nobody is there to start it"
    );
    let waits: Vec<_> = r
        .waiting
        .iter()
        .map(|w| (w.kind.as_str(), w.ticket.as_str()))
        .collect();
    assert_eq!(
        waits,
        [("cp1", "customer-emails"), ("cp1", "invoice-model")]
    );
    let v = serde_json::to_value(&r).unwrap();
    assert_eq!(v["tickets"][2]["waitingOn"][0], "invoice-model");
    assert!(v.get("trackerError").is_none() && v["waiting"][0].get("answerAt").is_none());
}

#[test]
fn a_held_queue_is_told_only_when_the_cli_says_so() {
    assert_eq!(run(WAITING).paused, None, "1.0.1 says nothing");
    let wire = serde_json::to_value(run(WAITING)).unwrap();
    assert!(wire.get("paused").is_none());
    let mut v: Value = serde_json::from_str(WAITING).unwrap();
    v["run"]["paused"] = true.into();
    assert_eq!(run(&v.to_string()).paused, Some(true));
}

#[test]
fn a_control_says_which_tickets_it_reached() {
    assert!(parse_doc(PAUSE).unwrap().applied.is_empty());
    let mut v: Value = serde_json::from_str(PAUSE).unwrap();
    v["applied"] = serde_json::json!([{"ticket": "invoice-model", "state": "requested"}]);
    let d = parse_doc(&v.to_string()).unwrap();
    assert_eq!(d.applied[0].ticket, "invoice-model");
    v["schema"] = "cohorte.run/2".into();
    assert_eq!(
        parse_doc(&v.to_string()).unwrap_err().code,
        ErrorCode::CohorteOutputInvalid
    );
}

#[test]
fn a_refusal_keeps_cohortes_words() {
    let e = refusal(1, UNKNOWN, "error: x");
    assert_eq!(e.code, ErrorCode::CohorteCliFailed);
    assert!(
        e.message.starts_with("no run of nothing-here"),
        "{}",
        e.message
    );
}

#[test]
fn the_stream_names_the_runs_on_its_first_line_and_at_each_change() {
    let hello: Value = serde_json::from_str(HELLO).unwrap();
    let Line::Change(c) = parse_line(&hello.to_string()) else {
        panic!("a change");
    };
    assert_eq!(c.runs.len(), 1);
    let r = &c.runs[0];
    assert_eq!((r.key.as_str(), r.state.as_str()), ("billing", "waiting"));
    assert_eq!(
        r.tickets[0].title, "customer-emails",
        "the stream has no title"
    );
    let states: Vec<String> = STREAM
        .lines()
        .filter_map(|l| match parse_line(l) {
            Line::Change(c) => c.runs.into_iter().next(),
            _ => None,
        })
        .map(|r| r.state)
        .collect();
    assert_eq!(states.first().map(String::as_str), Some("running"));
    assert_eq!(states.last().map(String::as_str), Some("waiting"));
}

#[test]
fn a_run_is_kept_once_and_a_new_stamp_alone_is_not_a_change() {
    let mut runs = Vec::new();
    assert!(fold(&mut runs, run(RUNNING), &titles()));
    let mut again = run(RUNNING);
    again.updated_at = Some("later".into());
    assert!(!fold(&mut runs, again, &titles()));
    assert!(fold(&mut runs, run(WAITING), &titles()));
    assert_eq!(runs.len(), 1);

    let hello: Value = serde_json::from_str(HELLO).unwrap();
    let mut old = runs_in_line(&hello).remove(0);
    old.key = "older".into();
    assert!(fold(&mut runs, old, &titles()));
    let keys: Vec<&str> = runs.iter().map(|r| r.key.as_str()).collect();
    assert_eq!(keys, ["billing", "older"], "newest first");
    assert_eq!(runs[1].tickets[1].title, "Invoice model");
}

#[test]
fn runs_are_read_when_something_changes_and_never_once_done() {
    let t0 = Instant::now();
    let mut r = Runs::default();
    let mut done = run(WAITING);
    done.state = "done".into();
    assert!(
        r.seen(&done),
        "done before the project was opened: no spawn"
    );
    assert!(r.due(t0).is_empty());

    assert!(!r.seen(&run(RUNNING)));
    assert_eq!(r.due(t0), ["billing"]);
    r.read("billing", true, t0);
    assert!(r.due(t0 + AT_MOST_EVERY).is_empty(), "nothing moved");
    r.stir();
    assert!(r.due(t0 + Duration::from_millis(500)).is_empty());
    assert_eq!(r.due(t0 + AT_MOST_EVERY), ["billing"], "kept until then");
    r.read("billing", true, t0);
    assert_eq!(r.due(t0 + SAFETY_EVERY), ["billing"]);

    assert!(!r.seen(&done), "it ended while we watched: read it whole");
    assert_eq!(r.due(t0), ["billing"]);
    r.read("billing", false, t0);
    assert!(r.due(t0 + SAFETY_EVERY).is_empty());
}

#[test]
fn a_key_is_never_a_flag() {
    for ok in ["billing", "a+b", "tickets-0f3a"] {
        assert!(check_key(ok).is_ok(), "{ok}");
    }
    for bad in ["", "--pause", "a b", "../x", "a;b"] {
        assert!(check_key(bad).is_err(), "{bad}");
    }
}

const DETACHED: &str = include_str!("fixtures/v1.2.0/run-detached.json");
const DETACHED_WAITING: &str = include_str!("fixtures/v1.2.0/run-detached-waiting.json");
const DETACHED_CANCELLED: &str = include_str!("fixtures/v1.2.0/run-detached-cancelled.json");

#[test]
fn only_1_2_0_and_later_detach_a_run() {
    for v in ["1.2.0", "1.3.1", "1.10.0"] {
        assert!(detaches(Some(v)), "{v}");
    }
    for v in [None, Some("unknown"), Some("1.0.1"), Some("1.1.1")] {
        assert!(!detaches(v), "{v:?}");
    }
}

#[test]
fn a_detached_run_stays_alive_while_it_waits() {
    assert!(run(DETACHED).running);
    let r = run(DETACHED_WAITING);
    assert_eq!((r.state.as_str(), r.running), ("waiting", true));
    assert_eq!(r.paused, Some(false));
    assert!(r.will_start("send-invoices"), "after its dependency");
    assert!(!r.will_start("invoice-model"), "it already did");
    let r = run(DETACHED_CANCELLED);
    assert_eq!((r.running, r.paused), (false, Some(true)));
}

#[test]
fn a_ticket_that_failed_is_no_longer_the_runs_to_start() {
    let mut r = run(DETACHED_WAITING);
    r.tickets[1].state = "failed".into();
    assert!(!r.will_start("send-invoices"));
}

#[cfg(unix)]
mod launching {
    use super::*;
    use std::sync::mpsc;

    fn fake(body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = std::env::temp_dir().join(format!("cohorte-{}", crate::ids::uuid()));
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    fn go(body: &str) -> (Result<(), AppError>, mpsc::Receiver<()>) {
        let bin = fake(body);
        let root = std::env::temp_dir().to_string_lossy().into_owned();
        let plan = cli::Plan::flow(&root, vec!["run".into(), "billing".into()], None);
        let (tx, rx) = mpsc::channel();
        let r = launch(&bin, &plan, move || {
            let _ = tx.send(());
        });
        let _ = std::fs::remove_file(bin);
        (r, rx)
    }

    #[test]
    fn a_run_is_left_running_and_its_end_is_told() {
        let t = Instant::now();
        let (r, ended) = go("echo started >&2; sleep 2; exit 2");
        assert!(r.is_ok());
        assert!(t.elapsed() < Duration::from_millis(1900), "not waited for");
        assert!(ended.try_recv().is_err());
        ended.recv_timeout(Duration::from_secs(10)).expect("ended");
    }

    #[test]
    fn a_refused_run_is_an_error_with_cohortes_message() {
        let doc = r#"{"schema":"cohorte.error/1","error":{"kind":"error","message":"a loop: a → b → a"},"exit":1}"#;
        let (r, _) = go(&format!("echo '{doc}'; echo 'error: a loop' >&2; exit 1"));
        let e = r.unwrap_err();
        assert_eq!(e.code, ErrorCode::CohorteCliFailed);
        assert_eq!(e.message, "a loop: a → b → a");
    }

    fn detached(body: &str) -> Result<Option<RunDoc>, AppError> {
        let bin = fake(body);
        let root = std::env::temp_dir().to_string_lossy().into_owned();
        let plan = cli::Plan::flow(&root, vec!["run".into(), "billing".into()], None);
        let r = launch_detached(&bin, &plan);
        let _ = std::fs::remove_file(bin);
        r
    }

    #[test]
    fn a_detached_run_is_asked_for_and_answers_with_itself() {
        let only_detached = |exit: i32| {
            format!(
                "case \"$*\" in *--detach*) ;; *) exit 9;; esac\ncat <<'DOC'\n{DETACHED}\nDOC\nexit {exit}"
            )
        };
        // 1: it ended at once on a ticket that failed. The run says it better than an error.
        for exit in [0, 1, 2] {
            let doc = detached(&only_detached(exit)).unwrap().expect("a run");
            assert_eq!(doc.run.key, "billing");
        }
        assert!(detached("exit 0").unwrap().is_none());
    }

    #[test]
    fn a_refused_detached_run_keeps_cohortes_message() {
        let doc = r#"{"schema":"cohorte.error/1","error":{"kind":"error","message":"this run is already being driven (pid 7)"},"exit":1}"#;
        let e = detached(&format!("echo '{doc}'; exit 1")).unwrap_err();
        assert_eq!(e.code, ErrorCode::CohorteCliFailed);
        assert_eq!(e.message, "this run is already being driven (pid 7)");
    }

    #[test]
    fn a_run_with_nothing_more_to_start_is_not_an_error() {
        assert!(go("exit 2").0.is_ok());
        assert!(go("exit 0").0.is_ok());
    }
}
