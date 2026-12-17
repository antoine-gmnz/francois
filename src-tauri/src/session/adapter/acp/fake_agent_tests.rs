//! MP-6 (FRAN-8): the ACP runtime against a REAL child process — `node` running
//! `fixtures/fake-acp.cjs`, spawned by the production `Transport::spawn` with
//! only the program swapped. No network, no account, no model.
//!
//! - Every ACP profile in the descriptor table is run against its committed
//!   handshake capture (`specs/research/fixtures/acp/<binary>-handshake.ndjson`):
//!   the argv and environment the profile builds reach the child, the
//!   `authenticate` it sends is one the agent offered, and the captured
//!   unauthenticated `session/new` error ends the turn instead of hanging it.
//!   A provider added with a fixture is covered here with no test of its own.
//! - A scripted turn proves the round trip a stdio child needs: streamed text,
//!   an approval answered over the pipe, a stop that cancels the prompt.
use super::testutil::*;
use super::transport::Launch;
use crate::session::adapter::descriptor::{descriptor, Transport as Wiring, ALL_RUNTIMES};
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("fixtures/fake-acp.cjs");

/// What the child recorded: `{pid, argv, env, cwd}`, then one `{stdin}` per line.
struct Record(PathBuf);

impl Record {
    fn new() -> Self {
        Record(std::env::temp_dir().join(format!("fake-acp-{}.ndjson", crate::ids::uuid())))
    }
    /// Whole lines only: the child may be mid-append (its first line is its
    /// whole environment), and a half-written line is not yet a record.
    fn lines(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.0)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }
    fn stdin(&self) -> Vec<Value> {
        self.lines()
            .into_iter()
            .filter_map(|l| l.get("stdin").cloned())
            .collect()
    }
    /// Wait for the child's reply to the agent request `id`.
    fn await_reply(&self, id: &str) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(reply) = self
                .stdin()
                .into_iter()
                .find(|m| m.get("method").is_none() && m["id"] == id)
            {
                return reply;
            }
            assert!(Instant::now() < deadline, "no reply to {id}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// The production spawn with one seam replaced: the program. The profile's
/// argv, the environment and the cwd are exactly what `AcpRuntime` built.
fn node_launcher(scenario: String, record: &Record, programs: Arc<Mutex<Vec<String>>>) -> Launcher {
    let record = record.0.to_string_lossy().into_owned();
    Arc::new(move |launch: Launch<'_>, receive| {
        programs.lock().unwrap().push(launch.program.to_string());
        let mut args = vec![
            "-e".to_string(),
            SCRIPT.to_string(),
            scenario.clone(),
            record.clone(),
        ];
        args.extend(launch.args.iter().cloned());
        Transport::spawn(
            Launch {
                program: "node",
                args: &args,
                ..launch
            },
            receive,
        )
    })
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("fake-acp-{tag}-{}", crate::ids::uuid()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn fixture(binary: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../specs/research/fixtures/acp")
        .join(format!("{binary}-handshake.ndjson"))
}

/// The captured response to the spike's request `id`.
fn captured(path: &Path, id: u64) -> Value {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .find(|m| m.get("method").is_none() && m["id"] == id)
        .unwrap_or_else(|| panic!("{} has no response {id}", path.display()))
}

#[test]
fn every_acp_profile_replays_its_captured_handshake_through_a_real_child() {
    let mut ran = Vec::new();
    for runtime in ALL_RUNTIMES {
        let Wiring::Acp(profile) = descriptor(runtime).transport else {
            continue;
        };
        let path = fixture(profile.cli.binary);
        assert!(
            path.is_file(),
            "{runtime:?}: every ACP provider commits its handshake capture at {}",
            path.display()
        );
        let record = Record::new();
        let programs = Arc::new(Mutex::new(Vec::new()));
        let runtime_under_test = AcpRuntime::with_launcher(
            profile,
            node_launcher(
                format!("handshake:{}", path.display()),
                &record,
                programs.clone(),
            ),
        );
        let home = temp_dir("home");
        let cwd = temp_dir("cwd");
        let mut ctx = context(None);
        ctx.cwd = cwd.to_string_lossy().into_owned();
        ctx.model_id = profile
            .models
            .first()
            .map_or("fake-model", |m| m.id)
            .to_string();
        let home_env = profile.cli.home_env;
        ctx.execution.environment = vec![(home_env.into(), home.to_string_lossy().into_owned())];
        let settings = LaunchSettings {
            model: ctx.model_id.clone(),
            effort: None,
            permission_mode: ctx.permission_mode.clone(),
        };

        let seen = Arc::new(Seen::default());
        let ended = match runtime_under_test.begin_turn(ctx, Arc::new(Sink(seen.clone()))) {
            Ok(_) => label(seen.finished().iter().rev().find(|e| is_end(e)).unwrap()),
            Err(error) => format!("failed {}", error.message),
        };

        // The captured `session/new` error is what ends the turn.
        let refusal = captured(&path, 2)["error"]["message"]
            .as_str()
            .unwrap_or_else(|| panic!("{runtime:?}: the capture's session/new is an error"))
            .to_string();
        assert!(
            ended.starts_with("failed ") && ended.contains(&refusal),
            "{runtime:?}: {ended}"
        );

        // The child is the profile's CLI, with the profile's argv and env.
        assert_eq!(programs.lock().unwrap()[0], profile.cli.program());
        let first = &record.lines()[0];
        let argv: Vec<String> = serde_json::from_value(first["argv"].clone()).unwrap();
        assert_eq!(argv, (profile.args)(&settings), "{runtime:?}");
        assert_eq!(
            first["env"][home_env],
            json!(home.to_string_lossy()),
            "{runtime:?}"
        );
        for (key, value) in profile.cli.env {
            assert_eq!(first["env"][*key], json!(value), "{runtime:?} {key}");
        }

        // initialize → authenticate (only with a method the agent offered) → session/new.
        let offered: Vec<String> = captured(&path, 1)["result"]["authMethods"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .collect();
        let sent = record.stdin();
        let methods: Vec<&str> = sent.iter().filter_map(|m| m["method"].as_str()).collect();
        let authenticates = profile
            .auth_method
            .is_some_and(|m| offered.iter().any(|o| o == m));
        let expected: Vec<&str> = if authenticates {
            vec!["initialize", "authenticate", "session/new"]
        } else {
            vec!["initialize", "session/new"]
        };
        assert_eq!(methods, expected, "{runtime:?}");
        if authenticates {
            assert_eq!(
                sent[1]["params"],
                json!({"methodId": profile.auth_method.unwrap()})
            );
        }
        assert_eq!(sent.last().unwrap()["params"]["mcpServers"], json!([]));

        drop(runtime_under_test);
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&cwd);
        ran.push(runtime);
    }
    assert!(ran.contains(&AgentRuntime::Grok), "{ran:?}");
}

/// A plain agent: no auth, no plan mode, no extensions.
static PLAIN: AcpProfile = AcpProfile {
    runtime: AgentRuntime::Grok,
    agent: "Fake",
    cli: &crate::vendor_cli::GROK,
    args: no_args,
    auth_method: None,
    plan_mode: None,
    extensions: &super::Extensions::NONE,
    models: &[],
};

fn scripted_turn(record: &Record) -> (AcpRuntime, Arc<Seen>, Arc<dyn TurnControl>, PathBuf) {
    let runtime = AcpRuntime::with_launcher(
        &PLAIN,
        node_launcher("turn".into(), record, Arc::new(Mutex::new(Vec::new()))),
    );
    let cwd = temp_dir("cwd");
    let mut ctx = context(None);
    ctx.cwd = cwd.to_string_lossy().into_owned();
    let seen = Arc::new(Seen::default());
    let control = runtime
        .begin_turn(ctx, Arc::new(Sink(seen.clone())))
        .unwrap();
    (runtime, seen, control, cwd)
}

#[test]
fn a_scripted_turn_streams_asks_over_the_pipe_and_finishes_once_allowed() {
    let record = Record::new();
    let (runtime, seen, control, cwd) = scripted_turn(&record);
    let events = seen.wait("the approval card", |e| has(e, "permission"));
    assert!(has(&events, "append"), "{:?}", labels(&events));
    let block = block_of(&events, "permission");
    assert_eq!(
        control.decide_permission(&block, PermissionDecision::Allow),
        ControlAck::Applied
    );
    assert_eq!(
        record.await_reply("perm-1")["result"],
        json!({"outcome": {"outcome": "selected", "optionId": "allow-once"}})
    );
    let events = seen.finished();
    assert_eq!(
        label(events.last().unwrap()),
        "finished",
        "{:?}",
        labels(&events)
    );
    assert!(
        labels(&events).contains(&"anchor fake-acp-session".to_string()),
        "{:?}",
        labels(&events)
    );
    drop(runtime);
    let _ = std::fs::remove_dir_all(&cwd);
}

#[test]
fn stopping_a_scripted_turn_cancels_the_prompt_in_the_child() {
    let record = Record::new();
    let (runtime, seen, control, cwd) = scripted_turn(&record);
    seen.wait("the approval card", |e| has(e, "permission"));
    control.interrupt();
    let events = seen.finished();
    assert_eq!(
        label(events.last().unwrap()),
        "finished",
        "{:?}",
        labels(&events)
    );
    let deadline = Instant::now() + Duration::from_secs(20);
    while !record
        .stdin()
        .iter()
        .any(|m| m["method"] == "session/cancel")
    {
        assert!(
            Instant::now() < deadline,
            "no session/cancel reached the child"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    drop(runtime);
    let _ = std::fs::remove_dir_all(&cwd);
}
